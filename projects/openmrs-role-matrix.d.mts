// Declares types for the OpenMRS role matrix.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Accounts } from "./openmrs-browser-accounts.mjs";

/** Returns measure Role Matrix. */
export function measureRoleMatrix(legacyAdmin: string, accounts: Accounts, targetOrigin?: URL): Promise<{
  passed: boolean;
  matrix: { side: string; role: string; search: number; found: boolean; registration: number; vitals: number | null; passed: boolean }[];
}>;
