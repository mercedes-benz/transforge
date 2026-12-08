#!/usr/bin/env bash
# Stages the dedicated AKS worker and runs a credential-free DBOS queue check.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

rollout_worker() {
  local runtime=${TF4_WORKER_IMAGE:-} fake=${TF4_FAKE_IMAGE:-} version addresses pending
  [[ "$runtime" =~ ^"$registry.azurecr.io/transforge4/runtime"@sha256:[a-f0-9]{64}$ ]] ||
    die "Provide TF4_WORKER_IMAGE as a pinned TF4 runtime image."
  [[ "$fake" =~ ^"$registry.azurecr.io/transforge4/agent-fake"@sha256:[a-f0-9]{64}$ ]] ||
    die "Provide TF4_FAKE_IMAGE as a pinned TF4 fake image."
  version="tf4-aks-${runtime##*@sha256:}"
  pending=$(k exec postgres-0 -- psql -XAt -v ON_ERROR_STOP=1 -U postgres -d tf4_import -c \
    "SELECT count(*) FROM dbos.workflow_status WHERE status IN ('ENQUEUED','DELAYED') OR (status='PENDING' AND executor_id='tf4-aks-worker');")
  [[ "$pending" == 0 ]] || die "Worker rollout requires no queued or recoverable workflow rows; no run was resumed."

  k apply --server-side -f infra/aks/worker-access.yaml
  k apply --server-side -f infra/crossplane/assets-xrd.yaml -f infra/crossplane/assets-composition.yaml
  node infra/aks/render-agent-workspaces.mjs "$runtime" | k apply --server-side -f -
  k create configmap agentrun-aks-workspace --from-file=infra/aks/agent-workspace.mjs --dry-run=client -o yaml |
    k apply --server-side -f -
  addresses=$({
    kubectl --kubeconfig "${TF4_KUBECONFIG:-$work/aks}" --context "${TF4_KUBE_CONTEXT:-$cluster}" -n default get svc kubernetes -o jsonpath='{.spec.clusterIP}{"\n"}'
    kubectl --kubeconfig "${TF4_KUBECONFIG:-$work/aks}" --context "${TF4_KUBE_CONTEXT:-$cluster}" -n default get endpointslice -l kubernetes.io/service-name=kubernetes -o jsonpath='{range .items[*]}{range .endpoints[*]}{.addresses[*]}{"\n"}{end}{end}'
  })
  node --input-type=module -e '
    import {isIP} from "node:net";
    const ips = [...new Set(process.argv[1].trim().split(/\s+/))];
    if (!ips.length || ips.some(ip => !isIP(ip))) throw Error("Invalid AKS API endpoint");
    process.stdout.write(JSON.stringify({apiVersion:"networking.k8s.io/v1",kind:"NetworkPolicy",
      metadata:{name:"worker-kubernetes-api"},spec:{podSelector:{matchLabels:{app:"worker"}},policyTypes:["Egress"],
      egress:[{to:ips.map(ip=>({ipBlock:{cidr:ip+(isIP(ip)===4?"/32":"/128")}})),ports:[{protocol:"TCP",port:443}]}]}}));
  ' "$addresses" | k apply --server-side -f -
  node --input-type=module -e '
    import {readFileSync} from "node:fs";
    import YAML from "yaml";
    const d = YAML.parseAllDocuments(readFileSync("infra/aks/runtime.yaml","utf8")).map(x=>x.toJS())
      .find(x=>x.kind==="Deployment" && x.metadata.name==="worker");
    d.spec.replicas=1;
    const c=d.spec.template.spec.containers[0];
    c.image=process.argv[1];
    c.env.push({name:"TF4_WORKER_VERSION",value:process.argv[2]},{name:"TF4_WORKER_FAKE_IMAGE",value:process.argv[3]});
    process.stdout.write(JSON.stringify(d));
  ' "$runtime" "$version" "$fake" | k apply --server-side --field-manager=tf4-worker-rollout -f -
  k rollout status deployment/worker --timeout=180s
  k exec deployment/worker -- node --import tsx --input-type=module -e '
    import {randomBytes} from "node:crypto";
    import {withClient} from "./src/esb/dbos.ts";
    import {runQueue} from "./src/esb/run-queue.ts";
    import {workerSmokeWorkflow} from "./src/console/worker-smoke.ts";
    const id="tf4-worker-smoke-"+randomBytes(16).toString("hex");
    await withClient(async client=>{
      const run=await client.enqueue({workflowName:workerSmokeWorkflow,workflowID:id,queueName:runQueue,
        appVersion:process.env.TF4_WORKER_VERSION});
      let timer;
      try {
        const result=await Promise.race([run.getResult(),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(new Error("Queue smoke timed out")),165000);
        })]);
        if(result.summary!=="queued executable workspace verified") throw Error("Workspace receipt mismatch");
        console.log(id+" "+result.summary);
      } finally { clearTimeout(timer); }
    });
  '
}
