#!/usr/bin/env bash
# Implements cluster.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

group=${TF4_AZURE_RESOURCE_GROUP:-}
cluster=${TF4_AZURE_CLUSTER:-}
location=${TF4_AZURE_LOCATION:-}
vnet=${TF4_REFERENCE_VNET:-}
version=1.36.5
die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 1 ]] || die 'Usage: infra/aks/cluster.sh check|create|pools'
case "$1" in check|create|pools) ;; *) die 'Invalid operation.';; esac
uuid='^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$'
[[ ${TF4_AZURE_SUBSCRIPTION:-} =~ $uuid ]] || die "Set TF4_AZURE_SUBSCRIPTION explicitly."
[[ -n "$group" && -n "$cluster" && "$location" =~ ^[a-z0-9]+$ ]] ||
  die "Set TF4_AZURE_RESOURCE_GROUP, TF4_AZURE_CLUSTER and TF4_AZURE_LOCATION."
a() { az "$@" --subscription "$TF4_AZURE_SUBSCRIPTION"; }

if [[ "$1" == check ]]; then
  [[ -n "${TF4_REFERENCE_CLUSTER:-}" && -n "$vnet" ]] || die "Set TF4_REFERENCE_CLUSTER and TF4_REFERENCE_VNET."
  a aks show -g "$group" -n "$TF4_REFERENCE_CLUSTER" \
    --query '{location:location,version:kubernetesVersion,networkPlugin:networkProfile.networkPlugin,networkPolicy:networkProfile.networkPolicy,outboundType:networkProfile.outboundType,api:apiServerAccessProfile,pools:agentPoolProfiles[].{name:name,size:vmSize,count:count}}' -o json
  a network vnet show -g "$group" -n "$vnet" \
    --query '{space:addressSpace.addressPrefixes,used:subnets[].addressPrefix,peerings:virtualNetworkPeerings[].remoteAddressSpace.addressPrefixes}' -o json
  exit
fi

[[ ${TF4_ACK_NEW_CLUSTER:-} == "$cluster" ]] || die "Set TF4_ACK_NEW_CLUSTER=$cluster after platform approval."
expected_network="[\"$location\",\"azure\",\"overlay\",\"calico\",\"loadBalancer\",true,true]"
existing=$(a aks list -g "$group" --query "[?name=='$cluster'].name | [0]" -o tsv)

verify_cluster() {
  local actual state
  [[ "$existing" == "$cluster" ]] || die "Create $cluster first."
  state=$(a aks show -g "$group" -n "$cluster" --query provisioningState -o tsv)
  [[ "$state" == Succeeded ]] || die "Cluster state is $state; do not reuse or modify it."
  actual=$(a aks show -g "$group" -n "$cluster" \
    --query '[location,networkProfile.networkPlugin,networkProfile.networkPluginMode,networkProfile.networkPolicy,networkProfile.outboundType,aadProfile.enableAzureRbac,apiServerAccessProfile.authorizedIpRanges != `null` && length(apiServerAccessProfile.authorizedIpRanges) > `0`]' -o json | tr -d '[:space:]')
  [[ "$actual" == "$expected_network" ]] ||
    die "Existing cluster does not match the reviewed baseline; refusing to modify it."
}

create_cluster() {
  [[ -z "$existing" ]] || { verify_cluster; return; }
  local cidr='[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}'
  [[ ${TF4_AKS_API_CIDRS:-} =~ ^$cidr(,$cidr)*$ && "$TF4_AKS_API_CIDRS" != *"/0"* ]] ||
    die "Set approved API administrative IPv4 CIDRs. TF3 has no network ACL; do not copy that default."
  python3 -c 'import ipaddress,sys
if not all(ipaddress.ip_network(cidr).is_global for cidr in sys.argv[1].split(",")):
    sys.exit("Expected globally routable administrative IPv4 CIDRs.")' "$TF4_AKS_API_CIDRS"

  a aks create --resource-group "$group" --name "$cluster" --location "$location" \
    --kubernetes-version "$version" --nodepool-name system --node-count 2 --node-vm-size Standard_D4s_v5 \
    --network-plugin azure --network-plugin-mode overlay --network-policy calico --load-balancer-sku standard \
    --outbound-type loadBalancer --enable-aad --enable-azure-rbac --enable-managed-identity \
    --api-server-authorized-ip-ranges "$TF4_AKS_API_CIDRS" --no-ssh-key --no-wait -o none
  printf '%s\n' "Creation submitted. Wait for the cluster before adding pools."
}

add_pool() {
  local name=$1 sku=$2 count=$3 actual
  shift 3
  actual=$(a aks nodepool list -g "$group" --cluster-name "$cluster" \
    --query "[?name=='$name'].vmSize | [0]" -o tsv)
  if [[ -n "$actual" ]]; then
    [[ "$actual" == "$sku" ]] || die "Existing pool $name uses a different SKU."
    printf '%s\n' "Pool $name already exists; autoscaling and taints were not changed."
    return
  fi
  a aks nodepool add -g "$group" --cluster-name "$cluster" -n "$name" --mode User \
    --node-vm-size "$sku" --node-count "$count" "$@"
}

case "$1" in
  create) create_cluster;;
  pools)
    verify_cluster
    add_pool user Standard_D4s_v5 2
    add_pool agents Standard_D8s_v5 0 --enable-cluster-autoscaler --min-count 0 --max-count 3 \
      --node-taints workload=tf4-agents:NoSchedule
    ;;
esac
