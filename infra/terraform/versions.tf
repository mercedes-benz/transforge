# Pins the providers for the AKS deployment model.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
terraform {
  required_version = "= 1.13.5"
  required_providers {
    azapi = {
      source  = "Azure/azapi"
      version = "= 2.14.0"
    }
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "= 4.55.0"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "= 3.1.1"
    }
  }
}

provider "azurerm" {
  features {}
}

provider "helm" {}
