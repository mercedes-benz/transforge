-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
CREATE TABLE IF NOT EXISTS public.tf4_artifact_index (
  run_id text NOT NULL,
  name text NOT NULL,
  digest text NOT NULL,
  pointer jsonb NOT NULL,
  PRIMARY KEY (run_id, name, digest)
);
