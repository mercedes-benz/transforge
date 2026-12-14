#!/usr/bin/env bash
# Implements platform.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set +x
set -euo pipefail
IFS=$'\n\t'

cd -- "$(dirname -- "$0")/../.."
cluster=${TF4_AZURE_CLUSTER:-}
group=${TF4_AZURE_RESOURCE_GROUP:-}
registry=${TF4_AZURE_REGISTRY:-}
namespace=transforge4
die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 1 ]] || die 'Usage: infra/aks/platform.sh install|smoke'
case "$1" in install|smoke) ;; *) die 'Invalid operation.';; esac
[[ "$registry" =~ ^[a-z0-9]{5,50}$ && -n "$group" && -n "$cluster" ]] ||
  die "Set TF4_AZURE_REGISTRY, TF4_AZURE_RESOURCE_GROUP and TF4_AZURE_CLUSTER."
[[ ${TF4_ACK_NEW_CLUSTER:-} == "$cluster" ]] || die "Set TF4_ACK_NEW_CLUSTER=$cluster."
[[ ${TF4_AZURE_SUBSCRIPTION:-} && -r ${TF4_KUBECONFIG:-} && ${TF4_KUBE_CONTEXT:-} ]] ||
  die "Set TF4_AZURE_SUBSCRIPTION, TF4_KUBECONFIG and TF4_KUBE_CONTEXT."
a() { az "$@" --subscription "$TF4_AZURE_SUBSCRIPTION"; }
k() { kubectl --kubeconfig "$TF4_KUBECONFIG" --context "$TF4_KUBE_CONTEXT" "$@"; }
server=$(k config view --minify -o jsonpath='{.clusters[0].cluster.server}')
fqdn=$(a aks show -g "$group" -n "$cluster" --query fqdn -o tsv)
[[ -n "$fqdn" && ( "$server" == "https://$fqdn:443" || "$server" == "https://$fqdn" ) ]] ||
  die "Kubeconfig does not point to the dedicated TF4 cluster."
# shellcheck source=infra/kind/versions.env
source infra/kind/versions.env

if [[ "$1" == install ]]; then
  helm upgrade --install crossplane crossplane --repo https://charts.crossplane.io/stable \
    --namespace crossplane-system --create-namespace --version "$CROSSPLANE_CHART_VERSION" \
    --kubeconfig "$TF4_KUBECONFIG" --kube-context "$TF4_KUBE_CONTEXT" --wait --timeout 5m
  helm upgrade --install traefik traefik --repo https://traefik.github.io/charts \
    --namespace traefik --create-namespace --version 42.4.3 -f infra/aks/traefik-values.yaml \
    --kubeconfig "$TF4_KUBECONFIG" --kube-context "$TF4_KUBE_CONTEXT" --wait --timeout 5m
  exit
fi

registry_host=$(a acr show --name "$registry" --query loginServer -o tsv)
[[ "$registry_host" =~ ^[a-z0-9]+([.-][a-z0-9]+)+$ ]] || die "ACR did not return a valid login server."
[[ ${TF4_FAKE_IMAGE:-} =~ ^"$registry_host/transforge4/agent-fake"@sha256:[a-f0-9]{64}$ ]] ||
  die "Specify the reviewed TF4 fake image digest."
[[ -n ${TF4_ACR_PULL_PASSWORD:-} ]] || die "Provide the ACR repository token credential through the environment."
k apply -f infra/aks/namespace.yaml
# Store only the registry read credential; never echo it or write a docker config to disk.
node --input-type=module -e '
  const [namespace, registry] = process.argv.slice(1);
  const auth = Buffer.from(`tf4-image-pull:${process.env.TF4_ACR_PULL_PASSWORD}`).toString("base64");
  const data = {".dockerconfigjson": Buffer.from(JSON.stringify({auths:{[registry]:{auth}}})).toString("base64")};
  process.stdout.write(JSON.stringify({apiVersion:"v1",kind:"Secret",metadata:{name:"tf4-image-pull",namespace},type:"kubernetes.io/dockerconfigjson",data}));
' "$namespace" "$registry_host" | k apply --server-side --field-manager=tf4-aks-kit -f - >/dev/null

# Use a dedicated Job-only role, not the kind bootstrap's full local permissions.
k -n "$namespace" create role tf4-smoke-jobs --verb=get,list,watch,create,patch,update,delete --resource=jobs.batch \
  --dry-run=client -o yaml | k apply -f -
k -n "$namespace" create rolebinding tf4-smoke-jobs --role=tf4-smoke-jobs --serviceaccount=crossplane-system:provider-kubernetes \
  --dry-run=client -o yaml | k apply -f -
k apply -f infra/aks/provider-runtime.yaml
printf 'apiVersion: pkg.crossplane.io/v1\nkind: Provider\nmetadata: {name: provider-kubernetes}\nspec:\n  package: %s\n  runtimeConfigRef: {name: provider-kubernetes}\n---\napiVersion: pkg.crossplane.io/v1\nkind: Function\nmetadata: {name: function-patch-and-transform}\nspec:\n  package: %s\n' \
  "$PROVIDER_KUBERNETES_PACKAGE" "$FUNCTION_PATCH_AND_TRANSFORM_PACKAGE" | k apply -f -
k wait provider.pkg.crossplane.io/provider-kubernetes function.pkg.crossplane.io/function-patch-and-transform \
  --for=condition=Healthy --timeout=300s
sed "s/namespace: tf4/namespace: transforge4/" infra/crossplane/provider-config.yaml | k apply -f -
k apply -f infra/crossplane/xrd.yaml
k wait xrd/agentruns.tf4.transforge.io --for=condition=Established --timeout=120s
sed "s|TF4_FAKE_IMAGE|$TF4_FAKE_IMAGE|g" infra/aks/smoke.yaml | k apply -f -
name="tf4-smoke-$(date +%s)"
printf 'apiVersion: tf4.transforge.io/v1alpha1\nkind: AgentRun\nmetadata: {name: %s, namespace: transforge4}\nspec:\n  crossplane:\n    compositionRef: {name: tf4-aks-agent-smoke}\n  runtime: fake\n  image: %s\n  runDir: smoke/fixture\n  timeoutSeconds: 120\n  rawTokenBudget: 1000\n' \
  "$name" "$TF4_FAKE_IMAGE" | k create -f -
k -n "$namespace" wait --for=create "job/$name-job" --timeout=120s
k -n "$namespace" wait --for=condition=Complete "job/$name-job" --timeout=150s
