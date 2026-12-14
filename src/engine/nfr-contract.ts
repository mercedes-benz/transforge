// Implements nfr contract.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { z } from "zod";
import { databaseUrlFromEnv, runtimeDatabaseMigrations } from "../esb/dbos.ts";
import { nfrChoice, nfrVerifier, type NfrChoice, type NfrDefinition } from "../playbook/nfr-schema.ts";
import { legacyDecisions } from "../project/legacy-decisions.ts";

/** Defines nfr Topic. */
export const nfrTopic = "nfr_contract";
/** Defines nfr Waiting. */
export const nfrWaiting = "waiting_nfr_contract";
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const nfrChoices = z.strictObject({ stateVersion: sha256, choices: z.array(nfrChoice).max(30) });
/** Defines nfr Submission. */
export const nfrSubmission = nfrChoices.extend({ decisions: legacyDecisions.optional() });
const nfrRules = z.array(z.strictObject({
  id: z.string(), mode: z.enum(["provide", "assume", "twin-mock"]), spec: z.string(), banLegacyLibs: z.array(z.string()),
  verifier: nfrVerifier.optional(),
  assumedTwinModule: z.string().optional(),
}));
/** Defines nfr Delegation. */
export const nfrDelegation = z.strictObject({ runId: z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/),
  operator: z.string().regex(/^[a-zA-Z0-9_.@-]{1,128}$/), delegatedBy: z.string().regex(/^[a-zA-Z0-9_.@-]{1,128}$/) });
const contractPayload = z.strictObject({
  runId: z.string(), stateVersion: sha256, by: z.string().min(1), at: z.iso.datetime(), choices: z.array(nfrChoice).max(30), rules: nfrRules,
  decisions: legacyDecisions.optional(),
  operator: nfrDelegation.shape.operator.optional(), delegatedBy: nfrDelegation.shape.delegatedBy.optional(),
});
const storedContract = contractPayload.extend({ sha256 });
type Contract = z.infer<typeof storedContract>;
const digest = (value: z.infer<typeof contractPayload>) => createHash("sha256").update(JSON.stringify(contractPayload.parse(value))).digest("hex");

/** Resolve Nfr Choices. */
export function resolveNfrChoices(schema: NfrDefinition[], choices: NfrChoice[]) {
  const selected = new Map(choices.map(choice => [choice.id, choice]));
  if (selected.size !== choices.length || choices.some(choice => !schema.some(row => row.id === choice.id))) return;
  const rules = [];
  for (const row of schema) {
    const choice = selected.get(row.id);
    if (!choice) {
      if (row.required) return;
      continue;
    }
    const spec = choice.mode === "provide" ? choice.spec : choice.mode === "assume" ? row.defaultSpec : row.twinModule;
    if (!spec) return;
    rules.push({ id: row.id, mode: choice.mode, spec, banLegacyLibs: row.banLegacyLibs, ...(row.verifier && { verifier: row.verifier }),
      ...(choice.mode === "assume" && row.assumedTwinModule && { assumedTwinModule: row.assumedTwinModule }) });
  }
  return rules;
}
/** Describes locked Nfr Rules. */
export type LockedNfrRules = NonNullable<ReturnType<typeof resolveNfrChoices>>;

/** Returns nfr Choice Modes Match. */
export function nfrChoiceModesMatch(choices: readonly NfrChoice[], rules: LockedNfrRules) {
  const modes = new Map(choices.map(({ id, mode }) => [id, mode]));
  return modes.size === choices.length && rules.length === choices.length &&
    new Set(rules.map(({ id }) => id)).size === rules.length && rules.every(({ id, mode }) => modes.get(id) === mode);
}

/** Returns sign Nfr Contract. */
export function signNfrContract(runId: string, input: z.infer<typeof nfrSubmission>, rules: LockedNfrRules, by: string, at: string,
  delegation?: Pick<z.infer<typeof nfrDelegation>, "operator" | "delegatedBy">): Contract {
  const payload = contractPayload.parse({ runId, by, at, ...input, rules,
    ...(delegation && { operator: delegation.operator, delegatedBy: delegation.delegatedBy }) });
  return { ...payload, sha256: digest(payload) };
}

async function contractDb<T>(action: (db: Client) => Promise<T>) {
  const db = new Client({ ...databaseConnection(databaseUrlFromEnv()), ...databaseLimits() });
  await db.connect();
  try {
    if (runtimeDatabaseMigrations()) await db.query(`CREATE TABLE IF NOT EXISTS public.tf4_nfr_contract (
      run_id text PRIMARY KEY, contract jsonb NOT NULL
    )`);
    return await action(db);
  } finally { await db.end(); }
}

/** Save Nfr Contract. */
export async function saveNfrContract(contract: Contract) {
  const parsed = storedContract.safeParse(contract);
  if (!parsed.success) return false;
  const { sha256, ...payload } = parsed.data;
  if (digest(payload) !== sha256 || !nfrChoiceModesMatch(payload.choices, payload.rules)) return false;
  return contractDb(async db => {
    const result = await db.query(`INSERT INTO public.tf4_nfr_contract (run_id, contract)
      VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING`, [payload.runId, JSON.stringify(parsed.data)]);
    if (result.rowCount) return true;
    const existing = await readContract(db, payload.runId);
    return existing?.by === payload.by && existing.stateVersion === payload.stateVersion &&
      existing.operator === payload.operator && existing.delegatedBy === payload.delegatedBy &&
      JSON.stringify(existing.choices) === JSON.stringify(payload.choices) && JSON.stringify(existing.rules) === JSON.stringify(payload.rules) &&
      JSON.stringify(existing.decisions) === JSON.stringify(payload.decisions);
  });
}

async function readContract(db: Client, runId: string) {
  const { rows } = await db.query("SELECT contract FROM public.tf4_nfr_contract WHERE run_id = $1", [runId]);
  if (!rows.length) return;
  const { sha256, ...payload } = storedContract.parse(rows[0]?.contract);
  if (payload.runId !== runId || digest(payload) !== sha256) throw new Error("NFR contract integrity verification failed.");
  return { ...payload, sha256 };
}

/** Read Nfr Contract. */
export const readNfrContract = (runId: string) => contractDb(db => readContract(db, runId));
