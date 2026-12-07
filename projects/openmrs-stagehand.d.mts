// Declares types for OpenMRS Stagehand integration.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Accounts } from "./openmrs-browser-accounts.mjs";
import type { loadTwinPlaybook } from "../modules/twin-browser-api/playbook.ts";

/** Select Kind I Pv4 Gateway. */
export function selectKindIPv4Gateway(gateways: string): string;

/** Returns measure Clinical Browser. */
export function measureClinicalBrowser(input: { runsRoot: string; runDir: string; targetPort: number; accounts: Accounts; testIds?: Record<string, string>;
  visualPolicy?: Awaited<ReturnType<typeof loadTwinPlaybook>>["visualParity"] }): Promise<{
  passed: boolean;
  results: Record<string, { id: string; passed: boolean; step?: number }[]>;
  visual?: { passed: boolean };
}>;
