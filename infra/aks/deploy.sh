#!/usr/bin/env bash
# Implements deploy.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set +x
set -euo pipefail
IFS=$'\n\t'
umask 077

cd -- "$(dirname -- "$0")/../.."
die() { printf '%s\n' "$*" >&2; exit 1; }
usage() { die 'Usage: infra/aks/deploy.sh check|deploy|migrate|database|secrets|identity|ingress|workspace-smoke|worker|project-config'; }
[[ $# == 1 ]] || usage
case "$1" in check|deploy|migrate|database|secrets|identity|ingress|workspace-smoke|worker|project-config) ;; *) usage;; esac
command -v kubectl >/dev/null || die "kubectl is required."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
registry=${TF4_AZURE_REGISTRY:-}
cluster=${TF4_AZURE_CLUSTER:-}
group=${TF4_AZURE_RESOURCE_GROUP:-}
namespace=transforge4
declare -A images=()
# shellcheck source=infra/aks/build.sh
source infra/aks/build.sh

render() {
  cp -- infra/aks/{kustomization,namespace,postgres,runtime,console-access,worker-access,preview-access,fixtures,network}.yaml "$work"
  if [[ -n "${TF4_RUNS_STORAGE_CLASS:-}" ]]; then
    [[ "$TF4_RUNS_STORAGE_CLASS" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "Invalid StorageClass name."
    sed -i "s/storageClassName: azurefile-csi-premium/storageClassName: $TF4_RUNS_STORAGE_CLASS/" "$work/runtime.yaml"
  fi
  if (( ${#images[@]} )); then
    {
      printf 'images:\n'
      local name
      for name in runtime nfr-fixtures postgres mailpit; do
        printf '  - name: tf4/%s\n    newName: %s/transforge4/%s\n    digest: %s\n' "$name" "$registry_host" "$name" "${images[$name]}"
      done
    } >>"$work/kustomization.yaml"
  fi
  kubectl kustomize "$work"
}

check_optional_manifests() {
  mkdir -p "$work/optional"
  cp -- infra/aks/{ingress,importer}.yaml "$work/optional/"
  printf 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources: [ingress.yaml, importer.yaml]\n' \
    >"$work/optional/kustomization.yaml"
  kubectl kustomize "$work/optional" >/dev/null
}

k() { kubectl --kubeconfig "${TF4_KUBECONFIG:-$work/aks}" --context "${TF4_KUBE_CONTEXT:-$cluster}" --namespace "$namespace" "$@"; }
connect() {
  command -v az >/dev/null || die "Azure CLI is required."
  [[ ${TF4_AZURE_SUBSCRIPTION:-} ]] || die "Set TF4_AZURE_SUBSCRIPTION explicitly."
  [[ "$registry" =~ ^[a-z0-9]{5,50}$ && "$cluster" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ && "$group" =~ ^[a-zA-Z0-9_.()-]+$ ]] ||
    die "Set the dedicated TF4 Azure registry, cluster, and resource group."
  if [[ -z ${TF4_KUBECONFIG:-} ]]; then
    az aks get-credentials --subscription "$TF4_AZURE_SUBSCRIPTION" --resource-group "$group" \
      --name "$cluster" --context "${TF4_KUBE_CONTEXT:-$cluster}" --file "$work/aks" >/dev/null
  fi
  local endpoint fqdn
  endpoint=$(k config view --minify -o jsonpath='{.clusters[0].cluster.server}')
  fqdn=$(az aks show --subscription "$TF4_AZURE_SUBSCRIPTION" -g "$group" -n "$cluster" --query fqdn -o tsv)
  [[ -n "$fqdn" && ( "$endpoint" == "https://$fqdn" || "$endpoint" == "https://$fqdn:443" ) ]] ||
    die "Kubeconfig does not point to the dedicated TF4 cluster."
}

resolve_registry() {
  registry_host=$(az acr show --subscription "$TF4_AZURE_SUBSCRIPTION" --name "$registry" --query loginServer -o tsv)
  [[ "$registry_host" =~ ^[a-z0-9]+([.-][a-z0-9]+)+$ ]] || die "ACR did not return a valid login server."
}

secret_manifest() {
  node --input-type=module -e '
    const [name, namespace, ...keys] = process.argv.slice(1);
    if (keys.some(key => !process.env[key])) process.exit(1);
    const data = Object.fromEntries(keys.map(key => [key, Buffer.from(process.env[key]).toString("base64")]));
    process.stdout.write(JSON.stringify({apiVersion:"v1", kind:"Secret", metadata:{name, namespace}, type:"Opaque", data}));
  ' "$1" "$namespace" "${@:2}"
}

configure_runs_smb() {
  [[ "$TF4_RUNS_STORAGE_CLASS" == azurefile-csi-premium ]] || return 0
  k wait --for=jsonpath='{.status.phase}'=Bound pvc/runs --timeout=5m
  local pv claim
  pv=$(k get pvc runs -o jsonpath='{.spec.volumeName}')
  claim=$(k get pv "$pv" -o jsonpath='{.spec.claimRef.namespace}/{.spec.claimRef.name}/{.spec.storageClassName}')
  [[ "$claim" == "$namespace/runs/$TF4_RUNS_STORAGE_CLASS" ]] || die "Unexpected runs PV binding."
  k patch pv "$pv" --type merge -p '{"spec":{"mountOptions":["uid=1000","gid=1000","dir_mode=0750","file_mode=0640","mfsymlinks","actimeo=30","nosharesock","vers=3.0","seal"]}}'
}

configure_console_capacity() {
  local kubeconfig=${TF4_KUBECONFIG:-$work/aks} context=${TF4_KUBE_CONTEXT:-$cluster} addresses
  addresses=$({
    kubectl --kubeconfig "$kubeconfig" --context "$context" -n default get svc kubernetes -o jsonpath='{.spec.clusterIP}{"\n"}'
    kubectl --kubeconfig "$kubeconfig" --context "$context" -n default get endpointslice -l kubernetes.io/service-name=kubernetes -o jsonpath='{range .items[*]}{range .endpoints[*]}{.addresses[*]}{"\n"}{end}{end}'
  })
  node --input-type=module -e '
    import {isIP} from "node:net";
    const ips = [...new Set(process.argv[1].trim().split(/\s+/))];
    if (!ips.length || ips.some(ip => !isIP(ip))) throw Error("Invalid AKS API endpoint");
    process.stdout.write(JSON.stringify({apiVersion:"networking.k8s.io/v1",kind:"NetworkPolicy",
      metadata:{name:"console-kubernetes-api"},spec:{podSelector:{matchLabels:{app:"console"}},policyTypes:["Egress"],
      egress:[{to:ips.map(ip=>({ipBlock:{cidr:ip+(isIP(ip)===4?"/32":"/128")}})),ports:[{protocol:"TCP",port:443}]}]}}));
  ' "$addresses" | k apply --server-side -f -
  k set env deployment/console "TF4_AZURE_CLUSTER=$cluster"
}

case "$1" in
  check)
    render >/dev/null
    check_optional_manifests
    printf '%s\n' "Rendered core, importer, and Traefik routing offline; no changes applied."
    ;;
  deploy)
    [[ ${TF4_ACK_STAGE_ONLY:-} == transforge4 ]] || die "Set TF4_ACK_STAGE_ONLY=transforge4; runtime remains held."
    TF4_RUNS_STORAGE_CLASS=${TF4_RUNS_STORAGE_CLASS:-azurefile-csi-premium}
    [[ -n ${POSTGRES_PASSWORD:-} ]] || die "Provide POSTGRES_PASSWORD via the environment."
    [[ -z "$(git status --short)" ]] || die "Build from a clean reviewed commit."
    digest_pin='@sha256:[a-f0-9]{64}$'
    connect
    resolve_registry
    [[ ${TF4_MAILPIT_IMAGE:-} =~ ^"$registry_host/transforge4/mailpit"$digest_pin ]] ||
      die "Set the digest-pinned ACR import in TF4_MAILPIT_IMAGE."
    k --request-timeout=10s get secret tf4-image-pull -o name
    existing=$(k --request-timeout=10s get statefulset/postgres deployment/console deployment/worker --ignore-not-found -o name)
    [[ -z "$existing" ]] || die "Runtime already exists. This kit does not overwrite an existing runtime."
    k --request-timeout=10s get storageclass managed-csi-premium "$TF4_RUNS_STORAGE_CLASS" -o name
    xrd_v2=$(k --request-timeout=10s get crd compositeresourcedefinitions.apiextensions.crossplane.io \
      -o jsonpath='{.spec.versions[?(@.name=="v2")].served}')
    [[ "$xrd_v2" == true ]] || die "The new cluster must serve Crossplane v2 XRDs before staging."
    revision="$(git rev-parse HEAD)-$(date +%s)"
    # Scope ACR operations as well as the kubeconfig to the explicit subscription.
    az() { command az "$@" --subscription "$TF4_AZURE_SUBSCRIPTION"; }
    build_images
    render >"$work/core.yaml"
    secret_manifest postgres-bootstrap POSTGRES_PASSWORD |
      k apply --server-side --field-manager=tf4-aks-kit -f - >/dev/null
    k apply -f "$work/core.yaml"
    configure_console_capacity
    k apply -f infra/aks/calico-metadata-deny.yaml
    configure_runs_smb
    k rollout status statefulset/postgres --timeout=5m
    for name in agent-controller-browser agent-vnc agent-codex agent-embedding; do
      printf '%s/transforge4/%s@%s\n' "$registry_host" "$name" "${images[$name]}"
    done
    printf '%s\n' "Staged only. Console, worker, and fixtures remain at zero replicas. No Ingress or Crossplane resources applied."
    ;;
  migrate)
    [[ ${TF4_ACK_OFFLINE_RESTORE:-} == transforge4 ]] || die "Set TF4_ACK_OFFLINE_RESTORE=transforge4 after reviewing the handoff."
    connect
    resolve_registry
    # shellcheck source=infra/aks/migrate.sh
    source infra/aks/migrate.sh
    migrate
    ;;
  database)
    [[ ${TF4_ACK_RUNTIME_SECRETS:-} == transforge4 ]] || die "Set TF4_ACK_RUNTIME_SECRETS=transforge4."
    connect
    source infra/aks/runtime-secrets.sh
    source infra/aks/runtime-database.sh
    configure_runtime_database
    ;;
  secrets)
    [[ ${TF4_ACK_RUNTIME_SECRETS:-} == transforge4 ]] || die "Set TF4_ACK_RUNTIME_SECRETS=transforge4."
    connect
    # shellcheck source=infra/aks/runtime-secrets.sh
    source infra/aks/runtime-secrets.sh
    configure_runtime_secrets
    ;;
  identity)
    [[ ${TF4_ACK_RUNTIME_SECRETS:-} == transforge4 ]] || die "Set TF4_ACK_RUNTIME_SECRETS=transforge4."
    connect
    source infra/aks/runtime-secrets.sh
    configure_console_oidc
    ;;
  ingress)
    [[ ${TF4_ACK_PUBLIC_INGRESS:-} == transforge4 ]] || die "Set TF4_ACK_PUBLIC_INGRESS=transforge4."
    connect
    source infra/aks/console-ingress.sh
    configure_console_ingress
    ;;
  workspace-smoke)
    [[ ${TF4_ACK_RUNTIME_SECRETS:-} == transforge4 ]] || die "Set TF4_ACK_RUNTIME_SECRETS=transforge4."
    connect
    resolve_registry
    source infra/aks/workspace-smoke.sh
    smoke_agent_workspace
    ;;
  worker)
    [[ ${TF4_ACK_RUNTIME_SECRETS:-} == transforge4 ]] || die "Set TF4_ACK_RUNTIME_SECRETS=transforge4."
    connect
    resolve_registry
    source infra/aks/runtime-database.sh
    source infra/aks/publication.sh
    source infra/aks/worker-rollout.sh
    rollout_worker
    ;;
  project-config)
    [[ ${TF4_ACK_RUNTIME_SECRETS:-} == transforge4 ]] || die "Set TF4_ACK_RUNTIME_SECRETS=transforge4."
    connect
    source infra/aks/worker-rollout.sh
    rollout_project_config
    ;;
esac
