-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
BEGIN;
LOCK TABLE public.tf4_projects, public.tf4_playbooks, public.tf4_playbook_revisions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.tf4_projects) OR EXISTS (SELECT FROM public.tf4_playbooks)
      OR EXISTS (SELECT FROM public.tf4_playbook_revisions) THEN
    RAISE EXCEPTION 'Export and remove tenant catalog data before rolling back.';
  END IF;
END;
$$;
DROP TABLE public.tf4_playbook_revisions, public.tf4_playbooks, public.tf4_projects;
COMMIT;
