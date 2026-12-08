#!/usr/bin/env bash
# Configures TLS and the restricted TF4 public load balancer.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0

configure_console_ingress() {
  set +x
  local ip=${TF4_CONSOLE_PUBLIC_IP:-}
  local pip=${TF4_CONSOLE_PUBLIC_IP_NAME:-} node_group
  [[ "$pip" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || die "Set TF4_CONSOLE_PUBLIC_IP_NAME."
  node_group=$(az aks show --subscription "$TF4_AZURE_SUBSCRIPTION" -g "$group" -n "$cluster" --query nodeResourceGroup -o tsv)
  [[ "$ip" == "$(az network public-ip show --subscription "$TF4_AZURE_SUBSCRIPTION" \
    -g "$node_group" -n "$pip" --query ipAddress -o tsv)" \
    && "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "Set TF4_CONSOLE_PUBLIC_IP to the reserved TF4 IPv4 address."
  local ranges
  ranges=$(python3 -c 'import ipaddress,json,sys
values = [ipaddress.IPv4Network(item.strip()) for item in sys.argv[1].split(",")]
if not values or any(not v.is_global or v.prefixlen == 0 for v in values):
    sys.exit("Set approved public IPv4 CIDRs in TF4_CONSOLE_INGRESS_CIDRS.")
print(json.dumps([str(v) for v in values]))' "${TF4_CONSOLE_INGRESS_CIDRS:-}")
  k get secret console-oidc -o name >/dev/null
  [[ "$(k get deployment console -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="AUTH_DEV_BYPASS")].value}')" == false ]] ||
    die "Disable the Console development bypass before enabling public ingress."
  [[ "$(k get deployment console -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="TF4_CONSOLE_OIDC_REQUIRE_ENTITLEMENT")].value}')" == true ]] ||
    die "Require enterprise OIDC entitlements before enabling public ingress."
  if [[ -z "$(k get secret console-tls --ignore-not-found -o name)" ]]; then
    local TLS_PRIVATE_KEY TLS_CERTIFICATE
    TLS_PRIVATE_KEY=$(openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256)
    TLS_CERTIFICATE=$(printf '%s\n' "$TLS_PRIVATE_KEY" | openssl req -new -x509 -days 90 -key /dev/stdin \
      -subj "/CN=$ip" -addext "subjectAltName=IP:$ip")
    export TLS_PRIVATE_KEY TLS_CERTIFICATE
    node --input-type=module -e '
      const data = {"tls.key": Buffer.from(process.env.TLS_PRIVATE_KEY).toString("base64"),
        "tls.crt": Buffer.from(process.env.TLS_CERTIFICATE).toString("base64")};
      process.stdout.write(JSON.stringify({apiVersion:"v1",kind:"Secret",metadata:{name:"console-tls",namespace:"transforge4"},
        type:"kubernetes.io/tls",data}));
    ' | k create -f - >/dev/null
  fi
  node --input-type=module -e '
    import fs from "node:fs";
    import YAML from "yaml";
    const [ip, ranges] = process.argv.slice(1);
    const docs = YAML.parseAllDocuments(fs.readFileSync("infra/aks/ingress.yaml", "utf8").replaceAll("tf4.invalid", ip));
    docs[0].setIn(["spec","ipAllowList","sourceRange"], JSON.parse(ranges));
    process.stdout.write(docs.map(doc => doc.toString()).join("---\n"));
  ' "$ip" "$ranges" | k apply --server-side -f -
  node --input-type=module -e '
    const [pip, ranges] = process.argv.slice(1);
    process.stdout.write(JSON.stringify({metadata:{annotations:{
      "service.beta.kubernetes.io/azure-load-balancer-internal":null,
      "service.beta.kubernetes.io/azure-pip-name":pip}},
      spec:{externalTrafficPolicy:"Local",loadBalancerSourceRanges:JSON.parse(ranges)}}));
  ' "$pip" "$ranges" | kubectl --kubeconfig "${TF4_KUBECONFIG:-$work/aks}" --context "${TF4_KUBE_CONTEXT:-$cluster}" -n traefik patch service traefik --type=merge --patch-file=/dev/stdin
  kubectl --kubeconfig "${TF4_KUBECONFIG:-$work/aks}" --context "${TF4_KUBE_CONTEXT:-$cluster}" -n traefik wait service/traefik --for=jsonpath='{.status.loadBalancer.ingress[0].ip}'="$ip" --timeout=300s
}
