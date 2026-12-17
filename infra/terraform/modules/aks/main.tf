# Describes AKS with managed networking and independently sized system, user and agent pools.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
terraform {
  required_providers {
    azurerm = {
      source = "hashicorp/azurerm"
    }
  }
}

variable "name" { type = string }
variable "resource_group" { type = string }
variable "location" { type = string }
variable "kubernetes_version" { type = string }
variable "tenant_id" { type = string }
variable "key_vault_csi" {
  type    = bool
  default = false
}
variable "api_cidrs" {
  type = set(string)
  validation {
    condition     = length(var.api_cidrs) > 0 && alltrue([for cidr in var.api_cidrs : can(cidrnetmask(cidr)) && !endswith(cidr, "/0")])
    error_message = "Specify nonempty restricted IPv4 CIDRs."
  }
}

resource "azurerm_kubernetes_cluster" "this" {
  name                      = var.name
  location                  = var.location
  resource_group_name       = var.resource_group
  dns_prefix                = var.name
  kubernetes_version        = var.kubernetes_version
  oidc_issuer_enabled       = var.key_vault_csi
  workload_identity_enabled = var.key_vault_csi

  default_node_pool {
    name       = "system"
    node_count = 2
    vm_size    = "Standard_D4s_v5"
  }
  identity { type = "SystemAssigned" }
  dynamic "key_vault_secrets_provider" {
    for_each = var.key_vault_csi ? [1] : []
    content {
      secret_rotation_enabled = false
    }
  }
  azure_active_directory_role_based_access_control {
    azure_rbac_enabled = true
    tenant_id          = var.tenant_id
  }
  api_server_access_profile {
    authorized_ip_ranges = var.api_cidrs
  }
  network_profile {
    network_plugin      = "azure"
    network_plugin_mode = "overlay"
    network_policy      = "calico"
    outbound_type       = "loadBalancer"
    load_balancer_sku   = "standard"
  }
}

output "cluster_id" {
  value = azurerm_kubernetes_cluster.this.id
}

output "oidc_issuer_url" {
  value = azurerm_kubernetes_cluster.this.oidc_issuer_url
}

output "key_vault_csi_object_id" {
  value = var.key_vault_csi ? azurerm_kubernetes_cluster.this.key_vault_secrets_provider[0].secret_identity[0].object_id : null
}

resource "azurerm_kubernetes_cluster_node_pool" "user" {
  name                  = "user"
  kubernetes_cluster_id = azurerm_kubernetes_cluster.this.id
  vm_size               = "Standard_D4s_v5"
  node_count            = 2
  auto_scaling_enabled  = true
  min_count             = 1
  max_count             = 3
  lifecycle { ignore_changes = [node_count] }
}

resource "azurerm_kubernetes_cluster_node_pool" "agents" {
  name                  = "agents"
  kubernetes_cluster_id = azurerm_kubernetes_cluster.this.id
  vm_size               = "Standard_D8s_v5"
  node_count            = 0
  auto_scaling_enabled  = true
  min_count             = 0
  max_count             = 3
  node_taints           = ["workload=tf4-agents:NoSchedule"]
  lifecycle { ignore_changes = [node_count] }
}
