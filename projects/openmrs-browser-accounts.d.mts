// Declares types for OpenMRS browser accounts.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Describes account. */
export type Account = { username: string; password: string };
/** Describes accounts. */
export type Accounts = Record<"clinician" | "viewer", Account>;
/** Create Matched Accounts. */
export function createMatchedAccounts(legacyAdmin: string): Promise<Accounts>;
/** With Fixture User Tokens. */
export function withFixtureUserTokens<T>(legacyAdmin: string, accounts: Accounts,
  checks: (tokens: Record<keyof Accounts, string>) => Promise<T>): Promise<T>;
