-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
BEGIN;
CREATE TABLE IF NOT EXISTS public.tf4_project_parity_thresholds (
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  min_ssim double precision CHECK (min_ssim IS NULL OR (min_ssim >= 0.5 AND min_ssim <= 1)),
  previous_digest text NOT NULL CHECK (previous_digest ~ '^[a-f0-9]{64}$'),
  actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  set_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, project_id, revision),
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.tf4_projects (tenant_id, project_id)
);
COMMIT;
