#!/usr/bin/env bash
# Implements verify up.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'
cd "$(dirname "$0")/../.."
kind_bin="${TF4_VERIFY_KIND_BIN:-kind}"
[[ "$("$kind_bin" version)" == 'kind v0.31.0 '* ]]
config="${TF4_VERIFY_KUBECONFIG:-$HOME/.kube/tf4-verify}"
umask 077
mkdir -p "$(dirname "$config")"
mkdir -p infra/kind/verify-state/runs
# The fake agent must be able to traverse the host-mounted directory.
chmod 0755 infra/kind/verify-state/runs
network=tf4-verify
docker network inspect "$network" >/dev/null 2>&1 || docker network create "$network" >/dev/null
export KIND_EXPERIMENTAL_DOCKER_NETWORK="$network"
if ! "$kind_bin" get clusters | rg -qx tf4-verify; then
  "$kind_bin" create cluster --name tf4-verify --config infra/kind/verify.yaml --kubeconfig "$config"
else
  if ! docker inspect tf4-verify-control-plane --format '{{range .Mounts}}{{if eq .Destination "/tf4-runs"}}{{.Source}}{{end}}{{end}}' |
    rg -Fxq "$(pwd -P)/infra/kind/verify-state/runs"; then
    printf '%s\n' 'The tf4-verify cluster lacks the dedicated runs mount. Recreate only tf4-verify.' >&2
    exit 1
  fi
  "$kind_bin" export kubeconfig --name tf4-verify --kubeconfig "$config"
fi
k() { kubectl --kubeconfig "$config" --context kind-tf4-verify "$@"; }
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
manifest="$scratch/calico.yaml"
curl -fsSL --max-time 60 https://raw.githubusercontent.com/projectcalico/calico/v3.31.4/manifests/calico.yaml -o "$manifest"
printf '%s  %s\n' 6e89ee080d6dae58c620c47e3fcb7a9bfc40748422c868c924b7482dd5145ce2 "$manifest" | sha256sum -c
sed -e 's|quay.io/calico/cni:v3.31.4|quay.io/calico/cni@sha256:210055d9682571ee5d6f724d774b54ef524ba7da51379abb6adc73b93eccd07f|g' \
    -e 's|quay.io/calico/node:v3.31.4|quay.io/calico/node@sha256:2a3656eb74aa76a697dec178dc089462a908c66360a838513f0c00c7245c5e6f|g' \
    -e 's|quay.io/calico/kube-controllers:v3.31.4|quay.io/calico/kube-controllers@sha256:89d02983f8cc13661bb07b172d4e298f60f5e9c5b26e3626d8e5caa0a66b1469|g' \
    -e 's/# - name: CALICO_IPV4POOL_CIDR/- name: CALICO_IPV4POOL_CIDR/' \
    -e 's/#   value: "192.168.0.0\/16"/  value: "10.245.0.0\/16"/' "$manifest" | k apply -f -
k -n kube-system rollout status ds/calico-node --timeout=240s
k -n kube-system rollout status deploy/calico-kube-controllers --timeout=120s
k wait --for=condition=Ready node/tf4-verify-control-plane --timeout=120s
helm_bin="${TF4_VERIFY_HELM_BIN:-helm}"
chart="$scratch/crossplane.tgz"
curl -fsSL --max-time 60 https://charts.crossplane.io/stable/crossplane-2.4.4.tgz -o "$chart"
printf '%s  %s\n' 629e0a22e41e94a2c117a1ca68ff75afbc3b2b5be64aae850fac35647f8e6bba "$chart" | sha256sum -c
"$helm_bin" --kubeconfig "$config" --kube-context kind-tf4-verify upgrade --install crossplane "$chart" \
  --namespace crossplane-system --create-namespace --wait --timeout 180s
k apply -f infra/crossplane/verify-provider.yaml
k wait provider.pkg.crossplane.io/tf4-verifier-kubernetes --for=condition=Healthy --timeout=180s
k apply -f infra/kind/verify-agent.yaml
k wait function.pkg.crossplane.io/function-patch-and-transform --for=condition=Healthy --timeout=180s
k apply -f infra/crossplane/provider-config.yaml -f infra/crossplane/xrd.yaml
k wait xrd/agentruns.tf4.transforge.io --for=condition=Established --timeout=120s
k apply -f infra/crossplane/composition.yaml
