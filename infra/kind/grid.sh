#!/usr/bin/env bash
# Implements grid.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'
cd "$(dirname "$0")/../.."
source infra/kind/versions.env
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp:?}"' EXIT
release="$tmp/keda.yaml"
curl -fsSL "https://github.com/kedacore/keda/releases/download/v${KEDA_VERSION}/keda-${KEDA_VERSION}.yaml" -o "$release"
printf '%s  %s\n' "$KEDA_SHA256" "$release" | sha256sum -c -
kube=(kubectl --context kind-tf4)
"${kube[@]}" apply --server-side -f "$release"
"${kube[@]}" -n keda rollout status deployment --timeout=180s
"${kube[@]}" apply -f infra/kind/bootstrap.yaml -f infra/crossplane/grid-xrd.yaml
"${kube[@]}" wait xrd/transforgegrids.tf4.transforge.io --for=condition=Established --timeout=120s
"${kube[@]}" apply -f infra/crossplane/grid-dev-local.yaml
