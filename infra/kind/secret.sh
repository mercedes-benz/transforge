#!/usr/bin/env bash
# Implements secret.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
# Creates the tf4-llm Secret from CODEX_* in the environment or .env.local.
set -euo pipefail
cd "$(dirname "$0")/../.."
kubectl config use-context kind-tf4 >/dev/null
kubectl create namespace tf4 --dry-run=client -o yaml | kubectl apply -f - >/dev/null
if [[ -f .env.local ]]; then
  while IFS='=' read -r key value || [[ -n "$key" ]]; do
    case "$key" in
      CODEX_API_KEY|CODEX_BASE_URL|CODEX_MODEL|CODEX_SECONDARY_MODEL)
        if [[ -z "${!key:-}" ]]; then
          value="${value%\"}"
          printf -v "$key" '%s' "${value#\"}"
        fi
        ;;
    esac
  done < .env.local
fi
for key in CODEX_API_KEY CODEX_BASE_URL CODEX_MODEL; do
  value="${!key:-}"
  if [[ -z "$value" || "$value" == *$'\n'* || "$value" == *$'\r'* ]]; then
    printf 'A single-line %s is required in the environment or .env.local\n' "$key" >&2
    exit 1
  fi
done
if [[ "${CODEX_SECONDARY_MODEL:-}" == *$'\n'* || "${CODEX_SECONDARY_MODEL:-}" == *$'\r'* ]]; then
  printf 'CODEX_SECONDARY_MODEL must be single-line\n' >&2
  exit 1
fi
printf 'CODEX_API_KEY=%s\nCODEX_BASE_URL=%s\nCODEX_MODEL=%s\nCODEX_SECONDARY_MODEL=%s\n' "$CODEX_API_KEY" "$CODEX_BASE_URL" "$CODEX_MODEL" "${CODEX_SECONDARY_MODEL:-}" |
  kubectl -n tf4 create secret generic tf4-llm --from-env-file=/dev/stdin --dry-run=client -o yaml |
  kubectl apply --server-side -f - >/dev/null
echo "secret tf4-llm applied in namespace tf4"
