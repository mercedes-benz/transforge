#!/usr/bin/env bash
# Stages the dedicated AKS worker and runs a credential-free DBOS queue check.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

render_project_config_patch() {
  node --input-type=module -e '
    import {readFileSync} from "node:fs";
    const [name, revision, ...keys] = process.argv.slice(1);
    if (!/^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/.test(name) || !/^\d+$/.test(revision) ||
        !keys.length || keys.some(key => !/^[a-z][a-z0-9-]{0,39}\.yaml$/.test(key))) {
      throw Error("Expected a ConfigMap name, revision, and one or more project YAML keys.");
    }
    const deployment = JSON.parse(readFileSync(0, "utf8"));
    const {metadata, spec} = deployment.spec.template;
    const index = spec.containers.findIndex(c => c.name === deployment.metadata.name);
    if (index < 0) throw Error("Expected a runtime container.");
    const container = spec.containers[index];
    const root = "/etc/tf4-projects", volume = "tf4-private-projects";
    const prefix = "/spec/template/spec/containers/" + index;
    const mounts = (container.volumeMounts ?? []).filter(m => m.mountPath !== root &&
      !(m.mountPath.startsWith(root + "/") && m.subPath));
    mounts.push(...keys.sort().map(key => ({name:volume, mountPath:root+"/"+key, subPath:key, readOnly:true})));
    const volumes = (spec.volumes ?? []).filter(v => v.name !== volume);
    volumes.push({name:volume,configMap:{name,items:keys.map(key=>({key,path:key}))}});
    const projectEnv = {name:"TF4_PROJECTS_DIR",value:root};
    const envIndex = container.env?.findIndex(e => e.name === projectEnv.name) ?? -1;
    const envPatch = envIndex >= 0 ? {op:"replace",path:prefix+"/env/"+envIndex,value:projectEnv} :
      container.env ? {op:"add",path:prefix+"/env/-",value:projectEnv} : {op:"add",path:prefix+"/env",value:[projectEnv]};
    process.stdout.write(JSON.stringify([
      {op:"test",path:"/metadata/resourceVersion",value:deployment.metadata.resourceVersion},
      {op:"add",path:"/spec/template/metadata/annotations",value:{...metadata.annotations,"tf4.transforge.io/project-config-revision":revision}},
      {op:"add",path:"/spec/template/spec/volumes",value:volumes},
      {op:"add",path:prefix+"/volumeMounts",value:mounts},envPatch
    ]));
  ' "$@"
}

rollout_project_config() {
  local name=${TF4_PROJECT_CONFIGMAP:-} revision deployment
  [[ "$name" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ && ${#name} -le 253 ]] ||
    die "Set TF4_PROJECT_CONFIGMAP to the approved ConfigMap name."
  local config
  config=$(k get configmap "$name" -o go-template='{{.metadata.resourceVersion}}{{"\n"}}{{range $key, $_ := .data}}{{$key}}{{"\n"}}{{end}}')
  local -a keys
  mapfile -t keys <<<"$config"
  revision=${keys[0]}
  for deployment in worker console; do
    k get deployment "$deployment" -o json | render_project_config_patch "$name" "$revision" "${keys[@]:1}" |
      k patch deployment "$deployment" --type=json --patch-file=/dev/stdin
    k rollout status deployment/"$deployment" --timeout=180s
  done
}

rollout_worker() {
  local runtime=${TF4_WORKER_IMAGE:-} fake=${TF4_FAKE_IMAGE:-} version addresses pending
  local embedding=${TF4_AKS_IMAGE_EMBEDDING:-} seed=${TF4_NFR_SEED_IMAGE:-}
  [[ "$runtime" =~ ^"$registry.azurecr.io/transforge4/runtime"@sha256:[a-f0-9]{64}$ ]] ||
    die "Provide TF4_WORKER_IMAGE as a pinned TF4 runtime image."
  [[ "$fake" =~ ^"$registry.azurecr.io/transforge4/agent-fake"@sha256:[a-f0-9]{64}$ ]] ||
    die "Provide TF4_FAKE_IMAGE as a pinned TF4 fake image."
  [[ -z "$embedding" || "$embedding" =~ ^"$registry.azurecr.io/transforge4/agent-embedding"@sha256:[a-f0-9]{64}$ ]] ||
    die "Provide TF4_AKS_IMAGE_EMBEDDING as a qualified TF4 embedding image digest."
  [[ -z "$seed" || "$seed" =~ ^"$registry.azurecr.io/transforge4/"[a-z0-9-]+@sha256:[a-f0-9]{64}$ ]] ||
    die "Provide TF4_NFR_SEED_IMAGE as a qualified TF4 PostgreSQL image digest."
  version="tf4-aks-${runtime##*@sha256:}"
  pending=$(k exec postgres-0 -- psql -XAt -v ON_ERROR_STOP=1 -U postgres -d tf4_import -c \
    "SELECT count(*) FROM dbos.workflow_status WHERE status IN ('ENQUEUED','DELAYED') OR (status='PENDING' AND executor_id='tf4-aks-worker');")
  [[ "$pending" == 0 ]] || die "Worker rollout requires no queued or recoverable workflow rows; no run was resumed."

  configure_age_provisioner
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
    for (const [name, value] of [["TF4_AKS_IMAGE_EMBEDDING",process.argv[4]],["TF4_NFR_SEED_IMAGE",process.argv[5]]])
      if (value) c.env.push({name,value});
    process.stdout.write(JSON.stringify(d));
  ' "$runtime" "$version" "$fake" "$embedding" "$seed" | k apply --server-side --field-manager=tf4-worker-rollout -f -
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
