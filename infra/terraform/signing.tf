# Models the optional access-policy signing vault and managed AKS encryption.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
variable "signing_vault" {
  type = object({
    name               = string
    ip_rules           = set(string)
    operator_object_id = string
    aks_egress_cidr    = optional(string)
  })
  default = null
  validation {
    condition     = var.signing_vault == null ? true : length(var.signing_vault.ip_rules) > 0 && alltrue([for cidr in var.signing_vault.ip_rules : can(cidrnetmask(cidr)) && !endswith(cidr, "/0")])
    error_message = "Specify nonempty restricted IPv4 CIDRs for the signing vault."
  }
  validation {
    condition     = try(var.signing_vault.aks_egress_cidr, null) == null ? true : can(cidrnetmask(var.signing_vault.aks_egress_cidr)) && endswith(var.signing_vault.aks_egress_cidr, "/32")
    error_message = "The AKS signing egress must be a single IPv4 /32."
  }
}

resource "azurerm_key_vault" "signing" {
  count                         = var.signing_vault == null ? 0 : 1
  name                          = var.signing_vault.name
  resource_group_name           = var.resource_group
  location                      = var.location
  tenant_id                     = var.tenant_id
  sku_name                      = "standard"
  rbac_authorization_enabled    = false
  soft_delete_retention_days    = 90
  purge_protection_enabled      = true
  public_network_access_enabled = true
  network_acls {
    bypass         = "AzureServices"
    default_action = "Deny"
    ip_rules       = setunion(var.signing_vault.ip_rules, toset(compact([var.signing_vault.aks_egress_cidr])))
  }
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [access_policy]
  }
}

resource "azurerm_key_vault_access_policy" "signing_operator" {
  count              = var.signing_vault == null ? 0 : 1
  key_vault_id       = azurerm_key_vault.signing[0].id
  tenant_id          = var.tenant_id
  object_id          = var.signing_vault.operator_object_id
  key_permissions    = ["Create", "Get", "Sign", "Verify"]
  secret_permissions = ["Get", "Set"]
}

resource "azurerm_key_vault_access_policy" "signing_csi" {
  count              = var.signing_vault == null ? 0 : 1
  key_vault_id       = azurerm_key_vault.signing[0].id
  tenant_id          = var.tenant_id
  object_id          = module.aks.key_vault_csi_object_id
  key_permissions    = ["Get", "Verify"]
  secret_permissions = ["Get"]
}

resource "azurerm_key_vault_key" "image_signing" {
  count        = var.signing_vault == null ? 0 : 1
  name         = "tf4-image-signing"
  key_vault_id = azurerm_key_vault.signing[0].id
  key_type     = "EC"
  curve        = "P-256"
  key_opts     = ["sign", "verify"]
  depends_on   = [azurerm_key_vault_access_policy.signing_operator]
  lifecycle {
    prevent_destroy = true
  }
}

resource "azurerm_user_assigned_identity" "image_signing" {
  count               = var.signing_vault == null ? 0 : 1
  name                = "id-tf4-image-signing"
  resource_group_name = var.resource_group
  location            = var.location
}

resource "azurerm_federated_identity_credential" "image_signing" {
  count               = var.signing_vault == null ? 0 : 1
  name                = "tf4-cluster-image-signing"
  resource_group_name = var.resource_group
  parent_id           = azurerm_user_assigned_identity.image_signing[0].id
  issuer              = module.aks.oidc_issuer_url
  audience            = ["api://AzureADTokenExchange"]
  subject             = "system:serviceaccount:transforge4:tf4-image-signer"
}

resource "azurerm_container_registry_scope_map" "image_signing" {
  count                   = var.signing_vault == null ? 0 : 1
  name                    = "tf4-signing-write"
  container_registry_name = var.registry_name
  resource_group_name     = var.registry_resource_group
  actions = [
    "repositories/transforge4/*/content/read",
    "repositories/transforge4/*/content/write",
    "repositories/transforge4/*/metadata/read",
  ]
}

resource "azurerm_container_registry_token" "image_signing" {
  count                   = var.signing_vault == null ? 0 : 1
  name                    = "tf4-signing-write"
  container_registry_name = var.registry_name
  resource_group_name     = var.registry_resource_group
  scope_map_id            = azurerm_container_registry_scope_map.image_signing[0].id
}

resource "azapi_update_resource" "platform_managed_kms" {
  count       = var.signing_vault == null ? 0 : 1
  type        = "Microsoft.ContainerService/managedClusters@2026-09-02-preview"
  resource_id = module.aks.cluster_id
  body = {
    properties = {
      securityProfile = {
        kubernetesResourceObjectEncryptionProfile = {
          infrastructureEncryption = "Enabled"
        }
      }
    }
  }
}
