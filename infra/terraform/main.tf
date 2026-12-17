# Connects the standalone AKS, registry token, and platform chart modules.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
variable "cluster_name" { type = string }
variable "resource_group" { type = string }
variable "location" { type = string }
variable "api_cidrs" { type = set(string) }
variable "kubernetes_version" { type = string }
variable "registry_name" { type = string }
variable "registry_resource_group" { type = string }
variable "tenant_id" { type = string }

module "aks" {
  source             = "./modules/aks"
  name               = var.cluster_name
  resource_group     = var.resource_group
  location           = var.location
  api_cidrs          = var.api_cidrs
  kubernetes_version = var.kubernetes_version
  tenant_id          = var.tenant_id
  key_vault_csi      = var.signing_vault != null
}

module "pull_token" {
  source         = "./modules/acr-token"
  registry       = var.registry_name
  resource_group = var.registry_resource_group
}

module "platform" {
  source           = "./modules/platform"
  kyverno_registry = var.signing_vault == null ? null : "${var.registry_name}.azurecr.io"
}
