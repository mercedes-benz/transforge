#!/usr/bin/env bash
# Implements up.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
# Idempotent: kind cluster tf4 + Crossplane + provider-kubernetes + function-patch-and-transform + AgentRun API.
set -euo pipefail
IFS=$'\n\t'
cd "$(dirname "$0")/../.."
source infra/kind/versions.env
mkdir -p runs infra/kind/ca
kind get clusters | grep -qx tf4 || kind create cluster --config infra/kind/kind.yaml
kubectl config use-context kind-tf4 >/dev/null
helm repo add crossplane-stable https://charts.crossplane.io/stable >/dev/null 2>&1 || true
helm repo update crossplane-stable >/dev/null
values=()
if [[ -s infra/kind/ca/corp-ca.pem ]]; then
  docker exec tf4-control-plane sh -c 'cp /tf4-ca/corp-ca.pem /usr/local/share/ca-certificates/corp-ca.crt && update-ca-certificates && systemctl restart containerd'
  kubectl create namespace crossplane-system --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  docker exec tf4-control-plane cat /etc/ssl/certs/ca-certificates.crt |
    kubectl -n crossplane-system create configmap corp-ca --from-file=ca-bundle.crt=/dev/stdin --dry-run=client -o yaml |
    kubectl apply --server-side --force-conflicts -f - >/dev/null
  values=(-f infra/kind/crossplane-values.yaml)
fi
helm upgrade --install crossplane crossplane-stable/crossplane --namespace crossplane-system --create-namespace \
  --version "$CROSSPLANE_CHART_VERSION" "${values[@]}" --wait --timeout 5m
kubectl apply -f infra/kind/bootstrap.yaml
kubectl apply -f infra/kind/console-access.yaml
cat <<YAML | kubectl apply -f -
apiVersion: pkg.crossplane.io/v1
kind: Provider
metadata: { name: provider-kubernetes }
spec:
  package: ${PROVIDER_KUBERNETES_PACKAGE}
  runtimeConfigRef: { name: provider-kubernetes }
---
apiVersion: pkg.crossplane.io/v1
kind: Function
metadata: { name: function-patch-and-transform }
spec:
  package: ${FUNCTION_PATCH_AND_TRANSFORM_PACKAGE}
YAML
kubectl wait provider.pkg.crossplane.io/provider-kubernetes --for=condition=Healthy --timeout=300s
kubectl wait function.pkg.crossplane.io/function-patch-and-transform --for=condition=Healthy --timeout=300s
kubectl apply -f infra/crossplane/provider-config.yaml
kubectl apply -f infra/crossplane/xrd.yaml
kubectl apply -f infra/crossplane/assets-xrd.yaml
kubectl wait xrd/agentruns.tf4.transforge.io xrd/agentassets.tf4.transforge.io --for=condition=Established --timeout=120s
kubectl apply -f infra/crossplane/composition.yaml
kubectl apply -f infra/crossplane/legacy-session-policy.yaml
kubectl apply -f infra/crossplane/assets-composition.yaml
kubectl get pods -n crossplane-system
