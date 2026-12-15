#!/usr/bin/env bash
# Implements migrate.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

migrate() {
  [[ -f "${TF4_REVIEWED_DB_DUMP:-}" && -d "${TF4_REVIEWED_RUN_EXPORT:-}" ]] ||
    die "Set TF4_REVIEWED_DB_DUMP and TF4_REVIEWED_RUN_EXPORT to the reviewed offline exports."
  local image name
  local -a runs
  IFS=, read -ra runs <<< "${TF4_MIGRATION_RUN_IDS:-}"
  (( ${#runs[@]} )) || die "Set TF4_MIGRATION_RUN_IDS."
  [[ "$(k get deployment console worker -o jsonpath='{range .items[*]}{.spec.replicas}{" "}{end}')" == '0 0 ' ]] ||
    die "Console and worker must stay scaled down."
  [[ -z "$(k get pods -l 'app in (console,worker)' -o name)" ]] ||
    die "Console and worker pods must have exited."
  for name in "${runs[@]}"; do
    [[ "$name" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$ ]] || die "Invalid migration run ID."
    [[ -d "$TF4_REVIEWED_RUN_EXPORT/$name" && ! -L "$TF4_REVIEWED_RUN_EXPORT/$name" ]] ||
      die "Missing reviewed export for $name."
  done
  [[ -z "$(find "$TF4_REVIEWED_RUN_EXPORT" -mindepth 1 ! -type f ! -type d -print -quit)" ]] ||
    die "Run export must contain only directories and regular files."
  [[ -z "$(find "$TF4_REVIEWED_RUN_EXPORT" -iname '*.env*' -o -iname '*credential*' -o -iname '*secret*' -o -name .git -o -iname '*.pem' -o -iname '*.key' -o -iname '*cookie*' -o -name '*session-storage*')" ]] ||
    die "Run export contains forbidden filenames."
  image=$(k get deployment console -o jsonpath='{.spec.template.spec.containers[0].image}')
  [[ "$image" =~ ^"$registry_host/transforge4/runtime"@sha256:[a-f0-9]{64}$ ]] ||
    die "Staged Console must reference a TF4 ACR image digest."
  # This Pod has no API credentials, Secrets, or network access other than namespace DNS.
  sed "s|tf4/runtime|$image|" infra/aks/importer.yaml | k create -f -
  trap 'k delete pod state-import --ignore-not-found --wait=false >&2 || true; rm -rf -- "$work"' EXIT
  k wait pod/state-import --for=condition=Ready --timeout=3m
  k exec state-import -- sh -ceu 'test -z "$(find /import -mindepth 1 -maxdepth 1 ! -name lost+found -print -quit)"'
  # Use a new, separate DB. createdb fails if a previous restore already created it.
  k exec postgres-0 -- sh -ceu 'export PGPASSWORD=$POSTGRES_PASSWORD; createdb -h 127.0.0.1 -U postgres tf4_import'
  k exec -i postgres-0 -- sh -ceu \
    'export PGPASSWORD=$POSTGRES_PASSWORD; exec pg_restore --exit-on-error --single-transaction --no-owner --no-privileges -h 127.0.0.1 -U postgres -d tf4_import' \
    <"$TF4_REVIEWED_DB_DUMP"
  k exec -i postgres-0 -- psql -X -v ON_ERROR_STOP=1 -U postgres -d tf4_import < infra/postgres/50-tenant-catalog.sql
  k exec -i postgres-0 -- psql -X -v ON_ERROR_STOP=1 -U postgres -d tf4_import < infra/postgres/60-project-parity-thresholds.sql
  tar -C "$TF4_REVIEWED_RUN_EXPORT" -cf - -- "${runs[@]}" |
    k exec -i state-import -- tar --no-same-owner --no-same-permissions --keep-old-files -xf - -C /import
  (cd -- "$TF4_REVIEWED_RUN_EXPORT"
    find "${runs[@]}" -type f -print0 | sort -z | xargs -0 sha256sum
  ) | k exec -i state-import -- sh -ceu 'cd /import; sha256sum --check --quiet'
  printf '%s\n' "Imported run file checksums match the reviewed export."
  printf '%s\n' "Offline import complete. Validate DBOS, graph and receipt integrity; do not scale workloads yet."
}
