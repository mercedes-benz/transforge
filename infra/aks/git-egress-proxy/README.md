<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# AKS Git egress proxy

Build the Squid image in the approved ACR from this directory, using a reviewed revision:

```sh
az acr build --registry "$TF4_REGISTRY" --image "transforge4/git-egress-proxy:$TF4_RELEASE_VERSION" infra/aks/git-egress-proxy
```

Scan the resulting digest, sign via the TF4 Cosign/Key Vault signing procedure,
and independently verify it against the active Kyverno public key. With the
approved kubeconfig selected, set `TF4_KUBE_CONTEXT`, `TF4_REGISTRY_HOST` and
`TF4_GIT_PROXY_DIGEST`, then run `bash infra/aks/git-egress-proxy.sh` during
an idle deployment window. `TF4_NAMESPACE` and
`TF4_AKS_AGENT_COMPOSITION` default to the standard AKS worker namespace and
composition. Repeat after a worker installation that regenerates the agent
composition. The helper checks enforcing admission and does not overwrite
unrelated Git settings.

The namespace must already have its standard default-deny and DNS policies.
Only the worker and explicitly labeled agent Pods can reach TCP/3128. The
proxy opens public TCP/443 connections only for CONNECT targets `github.com`,
`codeload.github.com`, `objects.githubusercontent.com` and `api.github.com`;
Git receives host-specific proxy configuration, not a global HTTPS proxy.
NetworkPolicies are additive. Verify a normal worker clone through the proxy,
then separately remove obsolete direct Git egress rules; do not remove rules
for unrelated HTTPS services.

For default-workspace Codex in `transforge4`, also set
`TF4_CODEX_MODEL_HOSTS` to the space-separated, operator-approved DNS hostnames
from the effective model endpoints (and any required identity endpoints).
Use exact hostnames, not URLs, IPs or wildcard domains. The same signed Squid
image serves a separate model CONNECT listener on TCP/3129; the Git listener
does not allow model hosts. The default workspace passes `HTTPS_PROXY` to
Codex only, with `NO_PROXY` for loopback because the Azure Workload Identity
adapter has a local Responses listener. The policy does not select isolated
workspaces. Repeat this helper after rolling out the worker's workspace
supervisor, or after regenerating the default composition.

Verify that Codex can reach the approved provider through the proxy and that
CONNECT to an unlisted hostname is denied. No direct model egress is rendered.
To disable model access, rerun the helper without `TF4_CODEX_MODEL_HOSTS` to
remove the listener, then remove the model proxy environment entry from the
default composition and delete the `tf4-codex-model-egress` policy.
