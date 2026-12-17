-- Provisions the opt-in cluster admission coordinator.
-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
BEGIN;
CREATE TABLE IF NOT EXISTS public.tf4_admission_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  project_cap integer NOT NULL CHECK (project_cap > 0),
  agent_cap integer NOT NULL CHECK (agent_cap > 0),
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0),
  held_scopes text[] NOT NULL DEFAULT '{}' CHECK (held_scopes <@ scopes)
);
CREATE TABLE IF NOT EXISTS public.tf4_admission_launch (
  position bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope text NOT NULL,
  run_id text NOT NULL,
  project text NOT NULL,
  workflow text NOT NULL CHECK (workflow IN ('tf4.run', 'tf4.twin-generate')),
  input jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'reserved', 'dispatched')),
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (scope, run_id)
);
CREATE TABLE IF NOT EXISTS public.tf4_admission_agent (
  namespace text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (namespace, name)
);
COMMIT;
