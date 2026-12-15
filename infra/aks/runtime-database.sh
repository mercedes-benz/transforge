#!/usr/bin/env bash
# Provisions a restricted login for the restored TF4 databases.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0

runtime_psql() {
  k exec -i statefulset/postgres -- psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$1" "${@:2}"
}

configure_age_provisioner() {
  runtime_psql tf4_import < infra/postgres/20-age-provisioner.sql
}

configure_tenant_catalog() {
  runtime_psql tf4_import < infra/postgres/50-tenant-catalog.sql
  runtime_psql tf4_import < infra/postgres/60-project-parity-thresholds.sql
  runtime_psql tf4_import -c 'GRANT USAGE ON SCHEMA public TO tf4_app; GRANT SELECT, INSERT ON public.tf4_projects, public.tf4_playbooks, public.tf4_playbook_revisions, public.tf4_project_parity_thresholds TO tf4_app;'
}

configure_runtime_database() {
  set +x
  local runtime_exists app_password database
  runtime_exists=$(k get secret runtime-db --ignore-not-found -o name)
  runtime_psql postgres <<'SQL'
SELECT 1 / count(*) FROM pg_database WHERE datname = 'tf4_import';
SELECT 'CREATE ROLE tf4_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tf4_app') \gexec
SELECT 'CREATE ROLE tf4_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tf4_owner') \gexec
ALTER DATABASE tf4 OWNER TO tf4_owner;
ALTER DATABASE tf4_import OWNER TO tf4_owner;
REVOKE CONNECT, TEMP ON DATABASE tf4, tf4_import FROM PUBLIC;
GRANT CONNECT ON DATABASE tf4_import TO tf4_app;
SQL
  for database in tf4 tf4_import; do
    runtime_psql "$database" < infra/aks/runtime-grants.sql
  done
  configure_age_provisioner
  configure_tenant_catalog
  if [[ -z "$runtime_exists" ]]; then
    app_password=$(openssl rand -hex 32)
    printf '%s\n' '\password tf4_app' "$app_password" "$app_password" | runtime_psql postgres >/dev/null
    local TF4_DATABASE_URL="postgresql://tf4_app:$app_password@postgres.transforge4.svc.cluster.local:5432/tf4_import"
    export TF4_DATABASE_URL
    create_runtime_secret runtime-db TF4_DATABASE_URL
  fi
}
