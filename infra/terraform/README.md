<!-- Documents terraform. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Terraform deployment model

This model is for format and schema validation only. It has not been applied
or imported. The modules describe AKS, ACR pull permissions, and the Helm
platform releases. The optional `signing_vault` input models a restricted
Key Vault, its EC signing key, the CSI add-on and access policy, the
federated signer and scoped registry token, and platform-managed Kubernetes
resource encryption. The model does not generate or store token passwords
or temporary signing grants. Set `signing_vault.aks_egress_cidr` in
private deployment inputs to the approved static AKS outbound IPv4 /32
when the CSI driver reaches the vault through public egress.

The same optional model includes the digest-pinned Kyverno Helm release.
The `kyverno` namespace and its read-only `tf4-image-pull` secret must
exist before installation. Render `infra/aks/kyverno-policy.yaml` with the
registry hostname and signing public key, and verify Audit admission
before switching both rules to Enforce.

```sh
terraform -chdir=infra/terraform fmt -check -recursive
terraform -chdir=infra/terraform init -backend=false
terraform -chdir=infra/terraform validate
```

The remote-state file is only a template. Use an encrypted, versioned Azure
Blob container with narrowly scoped data-plane access and locking.
