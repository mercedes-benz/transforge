# Defines a repository-scoped pull identity without generating credentials in Terraform state.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
terraform {
  required_providers {
    azurerm = {
      source = "hashicorp/azurerm"
    }
  }
}

variable "registry" { type = string }
variable "resource_group" { type = string }

resource "azurerm_container_registry_scope_map" "pull" {
  name                    = "tf4-image-pull"
  container_registry_name = var.registry
  resource_group_name     = var.resource_group
  actions                 = ["repositories/transforge4/*/content/read", "repositories/transforge4/*/metadata/read"]
}

resource "azurerm_container_registry_token" "pull" {
  name                    = "tf4-image-pull"
  container_registry_name = var.registry
  resource_group_name     = var.resource_group
  scope_map_id            = azurerm_container_registry_scope_map.pull.id
}
