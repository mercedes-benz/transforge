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
  if [[ ${TF4_UPDATE_CODEX_RESPONSES:-} == 1 ]]; then
    update_codex_responses
    return
  fi
  local key
  for key in TF4_DATABASE_URL AI_API_KEY AI_BASE_URL AI_MODEL; do
    [[ -n "${!key:-}" ]] || die "Set $key via the environment."
  done
  if [[ -n ${CODEX_API_VERSION:-} ]]; then
    [[ "$CODEX_API_VERSION" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}(-preview)?$ ]] ||
      die "CODEX_API_VERSION must use YYYY-MM-DD or YYYY-MM-DD-preview."
  fi
  configure_console_oidc
  local CODEX_API_KEY=$AI_API_KEY CODEX_BASE_URL=$AI_BASE_URL CODEX_MODEL=$AI_MODEL
  export CODEX_API_KEY CODEX_BASE_URL CODEX_MODEL
  create_runtime_secret runtime-db TF4_DATABASE_URL
  local -a llm=(CODEX_API_KEY CODEX_BASE_URL CODEX_MODEL)
  for key in CODEX_API_VERSION CODEX_RESPONSES_BASE_URL; do
    if [[ -n "${!key:-}" ]]; then
      export "$key"
      llm+=("$key")
    fi
  done
  if [[ -n "${TF4_EMBEDDING_BASE_URL:-}" ]]; then
    export TF4_EMBEDDING_BASE_URL
    llm+=(TF4_EMBEDDING_BASE_URL)
  fi
  create_runtime_secret tf4-llm "${llm[@]}"
}

update_codex_responses() {
  [[ -v CODEX_MODEL || -v CODEX_RESPONSES_BASE_URL || -v CODEX_API_VERSION ]] ||
    die "Set CODEX_MODEL, CODEX_RESPONSES_BASE_URL, or CODEX_API_VERSION to update tf4-llm."
  local -a keys=()
  local key
  for key in CODEX_MODEL CODEX_RESPONSES_BASE_URL CODEX_API_VERSION; do
    if [[ -v $key ]]; then
      export "$key"
      keys+=("$key")
    fi
  done
  node --input-type=module -e '
    const data = Object.fromEntries(process.argv.slice(1).map(key => {
      const value = process.env[key];
      if (key === "CODEX_MODEL" && (!value || /\s/.test(value)))
        throw Error("CODEX_MODEL must be a nonempty model or deployment name without whitespace.");
      if (key === "CODEX_API_VERSION" && value && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}(-preview)?(?![\s\S])/.test(value))
        throw Error("CODEX_API_VERSION must use YYYY-MM-DD or YYYY-MM-DD-preview.");
      if (key === "CODEX_RESPONSES_BASE_URL" && value) {
        const url = URL.parse(value);
        if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || /\s/.test(value))
          throw Error("CODEX_RESPONSES_BASE_URL must be an HTTPS base URL without credentials, query, or fragment.");
      }
      return [key, value ? Buffer.from(value).toString("base64") : null];
    }));
    process.stdout.write(JSON.stringify({data}));
  ' "${keys[@]}" | k patch secret tf4-llm --type=merge --patch-file=/dev/stdin -o name >/dev/null
  printf '%s\n' "Updated Codex Responses settings in tf4-llm."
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
