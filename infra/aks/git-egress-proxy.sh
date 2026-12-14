#!/usr/bin/env bash
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'
dir=$(dirname -- "${BASH_SOURCE[0]}")
namespace=${TF4_NAMESPACE:-transforge4}
composition=${TF4_AKS_AGENT_COMPOSITION:-agentrun-aks-workspace}
context=${TF4_KUBE_CONTEXT:?Set TF4_KUBE_CONTEXT to the approved TF4 AKS context.}
registry=${TF4_REGISTRY_HOST:?Set TF4_REGISTRY_HOST to the approved ACR login server.}
digest=${TF4_GIT_PROXY_DIGEST:?Set TF4_GIT_PROXY_DIGEST to an independently verified image digest.}
[[ "$composition" =~ ^[a-z0-9][a-z0-9.-]{0,251}[a-z0-9]$ ]]
k() { kubectl --context "$context" --namespace "$namespace" "$@"; }
render() { node "$dir/render-git-egress-proxy.mjs" "$1" "$namespace" "${@:2}"; }
manifest=$(render manifest "$registry" "$digest")

require_idle() {
  local pending agents
  pending=$(k exec postgres-0 -- psql -XAt -v ON_ERROR_STOP=1 -U postgres -d tf4_import -c \
    "SELECT count(*) FROM dbos.workflow_status WHERE status IN ('ENQUEUED','DELAYED') OR (status='PENDING' AND executor_id='tf4-aks-worker')")
  agents=$(k get agentrun -o name)
  if [[ "$pending" != 0 || -n "$agents" ]]; then
    echo "Egress proxy activation requires an idle worker and no AgentRuns." >&2
    return 1
  fi
}

require_idle
k get policies.kyverno.io tf4-verify-images -o json | jq -e '
  ([.spec.rules[] | select(.name=="approved-registry-digests") | .validate.failureAction] == ["Enforce"]) and
  ([.spec.rules[] | select(.name=="vault-signature") | .verifyImages[0].failureAction] == ["Enforce"])' >/dev/null
render admission "$registry" "$digest" | k create --dry-run=server -f - -o name
worker_patch=$(k get deploy worker -o json | render worker)
agent_patch=$(k get composition "$composition" -o json | render agent "$composition")

patch() {
  local type=$1 name=$2 data=$3
  shift 3
  if [[ "$data" != '[]' ]]; then
    printf '%s' "$data" | k patch "$type" "$name" --type=json --patch-file=/dev/stdin "$@"
  fi
}

patch deploy worker "$worker_patch" --dry-run=server
patch composition "$composition" "$agent_patch" --dry-run=server
printf '%s' "$manifest" | k apply --server-side --dry-run=server -f -
printf '%s' "$manifest" | k apply --server-side -f -
k rollout status deployment/tf4-git-egress-proxy --timeout=180s
require_idle
patch composition "$composition" "$agent_patch"
patch deploy worker "$worker_patch"
k rollout status deployment/worker --timeout=180s
