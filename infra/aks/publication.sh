#!/usr/bin/env bash
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

publish_egress_cidrs() {
  local -a cidrs=() hosts=()
  local host resolved
  [[ -z ${TF4_PUBLISH_EGRESS_CIDRS:-} ]] || cidrs+=("$TF4_PUBLISH_EGRESS_CIDRS")
  IFS=, read -r -a hosts <<<"${TF4_PUBLISH_EGRESS_HOSTS:-}"
  for host in ${hosts[@]+"${hosts[@]}"}; do
    [[ $host =~ ^[A-Za-z0-9.-]+$ ]] || die "Invalid TF4_PUBLISH_EGRESS_HOSTS entry: $host"
    resolved=$(node -e 'require("node:dns").promises.resolve4(process.argv[1]).then(
      addresses => { if (!addresses.length) process.exit(1); console.log(addresses.map(address => `${address}/32`).join(",")); },
      () => process.exit(1))' "$host") || die "Could not resolve an IPv4 address for publisher egress host: $host"
    cidrs+=("$resolved")
  done
  local IFS=,
  printf '%s' "${cidrs[*]-}"
}

configure_publication() {
  [[ ${TF4_PUBLICATION_MODE:-} == aks ]] || die "Set TF4_PUBLICATION_MODE=aks to configure AKS publication."
  local image=${TF4_CANDIDATE_PUBLISH_IMAGE:-} claim=${TF4_CANDIDATE_PUBLISH_PVC:-}
  local -a publisher=("$namespace" "$registry_host" "$image" "$claim" "$(publish_egress_cidrs)")
  local policy
  policy=$(k get policies.kyverno.io tf4-verify-images -o jsonpath='{.spec.rules[?(@.name=="vault-signature")].verifyImages[0].failureAction}')
  [[ "$policy" == Enforce ]] || die "Publisher requires the enforcing TF4 image signature policy."
  [[ "$(k get deployment worker -o jsonpath='{.spec.template.spec.volumes[?(@.name=="runs")].persistentVolumeClaim.claimName}')" == "$claim" ]] ||
    die "Publisher PVC must match the worker's runs claim."
  node --import tsx infra/aks/render-publication.ts pod "${publisher[@]}" | k create --dry-run=server -f - >/dev/null
  node --import tsx infra/aks/render-publication.ts resources "${publisher[@]}" | k apply --server-side -f -
  node --import tsx infra/aks/render-publication.ts job "${publisher[@]}" |
    k --as="system:serviceaccount:$namespace:tf4-worker" create --dry-run=server -f - >/dev/null
}
