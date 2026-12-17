# Pins Crossplane, the private Traefik release and optional Kyverno.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
terraform {
  required_providers {
    helm = {
      source = "hashicorp/helm"
    }
  }
}

resource "helm_release" "crossplane" {
  name             = "crossplane"
  chart            = "crossplane"
  repository       = "https://charts.crossplane.io/stable"
  version          = "2.4.4"
  namespace        = "crossplane-system"
  create_namespace = true
  wait             = true
}

resource "helm_release" "traefik" {
  name             = "traefik"
  chart            = "traefik"
  repository       = "https://traefik.github.io/charts"
  version          = "42.4.3"
  namespace        = "traefik"
  create_namespace = true
  wait             = true
  values           = [file("${path.module}/../../../aks/traefik-values.yaml")]
}

variable "kyverno_registry" {
  type    = string
  default = null
}

resource "helm_release" "kyverno" {
  count     = var.kyverno_registry == null ? 0 : 1
  name      = "tf4-kyverno"
  chart     = "oci://${var.kyverno_registry}/transforge4/kyverno-chart@sha256:ae87475ab2efedc133426c77228362e3d47234e76a3f7cfeced552666e6b3292"
  namespace = "kyverno"
  wait      = true
  values    = [replace(file("${path.module}/../../../aks/kyverno-values.yaml"), "REGISTRY_HOST", var.kyverno_registry)]
}
