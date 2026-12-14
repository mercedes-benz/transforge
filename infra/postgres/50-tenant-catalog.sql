-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
BEGIN;
CREATE TABLE IF NOT EXISTS public.tf4_projects (
  tenant_id text NOT NULL CHECK (tenant_id ~ '^tf4-tenant-[a-z0-9]+(-[a-z0-9]+)*$' AND length(tenant_id) <= 63),
  project_id text NOT NULL CHECK (project_id ~ '^[a-z][a-z0-9-]{0,39}$'),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  PRIMARY KEY (tenant_id, project_id)
);
CREATE TABLE IF NOT EXISTS public.tf4_playbooks (
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  playbook_id text NOT NULL CHECK (playbook_id ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  PRIMARY KEY (tenant_id, project_id, playbook_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.tf4_projects (tenant_id, project_id)
);
CREATE TABLE IF NOT EXISTS public.tf4_playbook_revisions (
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  playbook_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  previous_digest text NOT NULL CHECK (previous_digest ~ '^[a-f0-9]{64}$'),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$' AND digest <> previous_digest),
  actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  adopted_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, project_id, playbook_id, revision),
  FOREIGN KEY (tenant_id, project_id, playbook_id) REFERENCES public.tf4_playbooks (tenant_id, project_id, playbook_id)
);
COMMIT;
