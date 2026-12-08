#!/usr/bin/env bash
# Provisions runtime Secrets without persisting local manifests.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0

create_runtime_secret() {
  local existing
  existing=$(k get secret "$1" --ignore-not-found -o name)
  if [[ -n "$existing" ]]; then
    printf '%s\n' "Retained existing Secret: $1"
    return
  fi
  secret_manifest "$@" | k create -f - >/dev/null
  printf '%s\n' "Created Secret: $1"
}

configure_runtime_secrets() {
  set +x
  local key
  for key in TF4_DATABASE_URL AI_API_KEY AI_BASE_URL AI_MODEL; do
    [[ -n "${!key:-}" ]] || die "Set $key via the environment."
  done
  configure_console_oidc
  local CODEX_API_KEY=$AI_API_KEY CODEX_BASE_URL=$AI_BASE_URL CODEX_MODEL=$AI_MODEL
  export CODEX_API_KEY CODEX_BASE_URL CODEX_MODEL
  create_runtime_secret runtime-db TF4_DATABASE_URL
  create_runtime_secret tf4-llm CODEX_API_KEY CODEX_BASE_URL CODEX_MODEL
}

configure_console_oidc() {
  set +x
  local key
  local -a oidc=(TF4_CONSOLE_OIDC_ISSUER TF4_CONSOLE_PUBLIC_URL TF4_CONSOLE_OIDC_CLIENT_ID TF4_CONSOLE_OIDC_CLIENT_SECRET
    TF4_CONSOLE_OIDC_SCOPES TF4_CONSOLE_OIDC_ROLE_CLAIMS TF4_CONSOLE_OIDC_ROLE_MAP)
  for key in "${oidc[@]}"; do
    [[ -n "${!key:-}" ]] || die "Set $key via the environment."
  done
  [[ "$TF4_CONSOLE_OIDC_ISSUER" == https://* && "$TF4_CONSOLE_PUBLIC_URL" == https://* ]] ||
    die "Use HTTPS URLs for Console and the OIDC issuer."
  local TF4_CONSOLE_SESSION_SECRET=${TF4_CONSOLE_SESSION_SECRET:-}
  [[ -n "$TF4_CONSOLE_SESSION_SECRET" ]] || TF4_CONSOLE_SESSION_SECRET=$(openssl rand -hex 32)
  [[ ${#TF4_CONSOLE_SESSION_SECRET} -ge 32 ]] || die "Console session secret must be at least 32 characters."
  export TF4_CONSOLE_SESSION_SECRET
  create_runtime_secret console-oidc "${oidc[@]}" TF4_CONSOLE_SESSION_SECRET
}
