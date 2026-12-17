-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
BEGIN;
LOCK TABLE public.tf4_project_parity_thresholds IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.tf4_project_parity_thresholds) THEN
    RAISE EXCEPTION 'Export and remove project parity threshold history before rolling back.';
  END IF;
END;
$$;
DROP TABLE public.tf4_project_parity_thresholds;
COMMIT;
