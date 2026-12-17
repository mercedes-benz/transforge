#!/usr/bin/env bash
# Implements metrics.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'
context=kind-tf4
node=tf4-control-plane
namespace=kube-system
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
kubectl=(kubectl --context "$context")

curl -fSL --max-time 30 https://github.com/kubernetes-sigs/metrics-server/releases/download/v0.8.1/components.yaml -o "$work/components.yaml"
printf '%s  %s\n' 4a672c4891902573a3ff753cece5de1bf1f55dd053403dfec39df9d1636b7ff1 "$work/components.yaml" | sha256sum -c -
docker exec "$node" cat /var/lib/kubelet/pki/kubelet.crt > "$work/kubelet.crt"
ip="$("${kubectl[@]}" get node "$node" -o 'jsonpath={.status.addresses[?(@.type=="InternalIP")].address}')"
patch="$(jq -nc --arg ip "$ip" --arg node "$node" '{
  spec:{template:{spec:{
    hostAliases:[{ip:$ip,hostnames:[$node]}],
    volumes:[{name:"kubelet-tls",configMap:{name:"tf4-kubelet-tls"}}],
    containers:[{name:"metrics-server",
      args:["--cert-dir=/tmp","--secure-port=10250","--kubelet-preferred-address-types=Hostname","--kubelet-use-node-status-port","--metric-resolution=15s","--kubelet-certificate-authority=/etc/kubelet-tls/kubelet.crt"],
      resources:{limits:{cpu:"250m",memory:"300Mi"}},
      volumeMounts:[{name:"kubelet-tls",mountPath:"/etc/kubelet-tls",readOnly:true}]
    }]
  }}}
}')"
"${kubectl[@]}" apply -f "$work/components.yaml"
"${kubectl[@]}" -n "$namespace" create configmap tf4-kubelet-tls --from-file="kubelet.crt=$work/kubelet.crt" --dry-run=client -o yaml |
  "${kubectl[@]}" apply -f -
"${kubectl[@]}" -n "$namespace" patch deployment metrics-server --type=strategic --patch "$patch"
"${kubectl[@]}" -n "$namespace" rollout status deployment/metrics-server --timeout=90s
