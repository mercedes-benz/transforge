# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
terraform {
  required_version = "= 1.13.5"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "= 4.55.0"
    }
  }
}

variable "resource_group" { type = string }
variable "location" { type = string }
variable "tenant_id" { type = string }
variable "oidc_issuer" { type = string }
variable "agent_namespace" { type = string }
variable "agent_service_account" { type = string }
variable "identity_name" { type = string }
variable "openai_account_name" { type = string }
variable "openai_deployments" {
  type = map(object({
    model    = string
    version  = string
    sku      = string
    capacity = number
  }))
}
variable "postgres_server_name" { type = string }
variable "postgres_database_name" { type = string }
variable "postgres_sku" { type = string }
variable "postgres_storage_mb" { type = number }
variable "postgres_subnet_id" { type = string }
variable "postgres_dns_zone_id" { type = string }
variable "postgres_admin_group" {
  type = object({
    object_id = string
    name      = string
  })
}
variable "blob_account_name" { type = string }
variable "private_endpoint_subnet_id" { type = string }
variable "openai_dns_zone_id" { type = string }
variable "blob_dns_zone_id" { type = string }

resource "azurerm_user_assigned_identity" "agent" {
  name                = var.identity_name
  resource_group_name = var.resource_group
  location            = var.location
}

resource "azurerm_federated_identity_credential" "agent" {
  name                = "agent-workload"
  resource_group_name = var.resource_group
  parent_id           = azurerm_user_assigned_identity.agent.id
  audience            = ["api://AzureADTokenExchange"]
  issuer              = var.oidc_issuer
  subject             = "system:serviceaccount:${var.agent_namespace}:${var.agent_service_account}"
}

resource "azurerm_cognitive_account" "model" {
  name                          = var.openai_account_name
  resource_group_name           = var.resource_group
  location                      = var.location
  kind                          = "OpenAI"
  sku_name                      = "S0"
  custom_subdomain_name         = var.openai_account_name
  public_network_access_enabled = false
  local_auth_enabled            = false
}

resource "azurerm_cognitive_deployment" "model" {
  for_each             = var.openai_deployments
  name                 = each.key
  cognitive_account_id = azurerm_cognitive_account.model.id

  model {
    format  = "OpenAI"
    name    = each.value.model
    version = each.value.version
  }

  sku {
    name     = each.value.sku
    capacity = each.value.capacity
  }

  version_upgrade_option = "NoAutoUpgrade"
}

resource "azurerm_role_assignment" "inference" {
  scope                = azurerm_cognitive_account.model.id
  role_definition_name = "Cognitive Services OpenAI User"
  principal_id         = azurerm_user_assigned_identity.agent.principal_id
}

resource "azurerm_postgresql_flexible_server" "database" {
  name                          = var.postgres_server_name
  location                      = var.location
  resource_group_name           = var.resource_group
  version                       = "16"
  sku_name                      = var.postgres_sku
  storage_mb                    = var.postgres_storage_mb
  backup_retention_days         = 14
  delegated_subnet_id           = var.postgres_subnet_id
  private_dns_zone_id           = var.postgres_dns_zone_id
  public_network_access_enabled = false

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = false
    tenant_id                     = var.tenant_id
  }
}

resource "azurerm_postgresql_flexible_server_active_directory_administrator" "database" {
  server_name         = azurerm_postgresql_flexible_server.database.name
  resource_group_name = var.resource_group
  tenant_id           = var.tenant_id
  object_id           = var.postgres_admin_group.object_id
  principal_name      = var.postgres_admin_group.name
  principal_type      = "Group"
}

resource "azurerm_postgresql_flexible_server_configuration" "tls" {
  name      = "require_secure_transport"
  server_id = azurerm_postgresql_flexible_server.database.id
  value     = "on"
}

resource "azurerm_postgresql_flexible_server_database" "application" {
  name      = var.postgres_database_name
  server_id = azurerm_postgresql_flexible_server.database.id
  charset   = "UTF8"
  collation = "en_US.utf8"
}

resource "azurerm_storage_account" "evidence" {
  name                            = var.blob_account_name
  resource_group_name             = var.resource_group
  location                        = var.location
  account_tier                    = "Standard"
  account_replication_type        = "ZRS"
  min_tls_version                 = "TLS1_2"
  https_traffic_only_enabled      = true
  public_network_access_enabled   = false
  allow_nested_items_to_be_public = false
  shared_access_key_enabled       = false

  blob_properties {
    versioning_enabled = true
    delete_retention_policy {
      days = 14
    }
  }
}

resource "azurerm_private_endpoint" "service" {
  for_each = {
    openai = { target = azurerm_cognitive_account.model.id, group = "account", dns = var.openai_dns_zone_id }
    blob   = { target = azurerm_storage_account.evidence.id, group = "blob", dns = var.blob_dns_zone_id }
  }

  name                = "pe-${each.key}-${var.identity_name}"
  location            = var.location
  resource_group_name = var.resource_group
  subnet_id           = var.private_endpoint_subnet_id

  private_service_connection {
    name                           = each.key
    private_connection_resource_id = each.value.target
    subresource_names              = [each.value.group]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = each.key
    private_dns_zone_ids = [each.value.dns]
  }
}

output "agent_client_id" { value = azurerm_user_assigned_identity.agent.client_id }
output "openai_endpoint" { value = azurerm_cognitive_account.model.endpoint }
output "postgres_fqdn" { value = azurerm_postgresql_flexible_server.database.fqdn }
output "blob_endpoint" { value = azurerm_storage_account.evidence.primary_blob_endpoint }
