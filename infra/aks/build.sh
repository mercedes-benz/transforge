#!/usr/bin/env bash
# Implements build.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

scan_image() {
  if command -v trivy >/dev/null; then
    trivy image --skip-db-update --skip-java-db-update --offline-scan --scanners vuln \
      --severity HIGH,CRITICAL --exit-code 1 "$1" >&2
  else
    echo "Trivy unavailable; obtain the approved image scan before activation." >&2
  fi
}

build_image() {
  local name=$1 dockerfile=$2 context=$3 digest
  digest=$(cd -- "$context" && az acr build --registry "$registry" --image "transforge4/$name:$revision" \
    --file "$dockerfile" --no-logs \
    --query "outputImages[?repository=='transforge4/$name' && tag=='$revision'].digest | [0]" -o tsv .)
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || die "ACR did not return a digest for $name."
  scan_image "$registry.azurecr.io/transforge4/$name@$digest"
  printf '%s\n' "$digest"
}

build_images() {
  local name build_dir="$work/build"
  mkdir -p "$build_dir"
  # ACR sees only files archived from the reviewed, tracked source allowlist.
  git archive HEAD package.json package-lock.json src modules console agents playbooks projects prompts skills \
    twins/s3-mock twins/svf-pdf infra/aks/runtime.Dockerfile infra/aks/kubectl infra/aks/fixtures.Dockerfile infra/postgres \
    images/agent-controller-browser images/agent-vnc images/agent-codex images/agent-embedding images/shared |
    tar --same-permissions -xf - -C "$build_dir"
  mkdir -p "$build_dir/images/ca"
  install -m 644 /dev/null "$build_dir/images/ca/.keep"
  for name in runtime nfr-fixtures postgres agent-controller-browser agent-vnc agent-codex agent-embedding; do
    case "$name" in
      runtime) images[$name]=$(build_image "$name" infra/aks/runtime.Dockerfile "$build_dir");;
      nfr-fixtures) images[$name]=$(build_image "$name" infra/aks/fixtures.Dockerfile "$build_dir");;
      postgres) images[$name]=$(build_image "$name" Dockerfile "$build_dir/infra/postgres");;
      agent-*) images[$name]=$(build_image "$name" "images/$name/Dockerfile" "$build_dir");;
    esac
  done
  images[mailpit]=${TF4_MAILPIT_IMAGE##*@}
  scan_image "$TF4_MAILPIT_IMAGE"
}
