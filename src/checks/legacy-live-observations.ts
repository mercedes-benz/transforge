// Implements legacy live observations.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash, type KeyObject } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { compareMutation, type Row } from "../../modules/twin-db-diff/index.ts";
import { screenVerdict } from "../engine/business-parity.ts";
import { requestLegacy } from "../engine/legacy-session.ts";
import { type ParityScreen } from "../project/parity-schema.ts";
import type { CandidateBinding } from "./legacy-evidence.ts";
import { signRuntimeEvidence, type RuntimeEvidenceSigner } from "./signed-runtime-evidence.ts";

type Side = "legacy" | "target";
type Named = { id: string; name: string };
type Capture = (screen: ParityScreen) => Promise<unknown>;
type ApiObservation = { status: number; value: unknown };
type ApiCase = Named & { expectedStatus?: number; legacy(): Promise<ApiObservation>; target(): Promise<ApiObservation> };
type DbCase = Named & { keys: string[]; snapshot(side: Side): Promise<Row[]>; mutate(): Promise<void> };
type Cases = {
  screen: (Named & { screen: ParityScreen })[];
  api: ApiCase[];
  db: DbCase[];
};
type Config = {
  observedImageDigest: string;
  minSsim: number;
  legacyCapture: Capture;
  targetCapture: Capture;
  canMutate: (action: string) => boolean;
  allowMissingDb?: boolean;
} & ({ keys: Readonly<Record<"stagehand-screen" | "api-parity" | "postgres-db-diff", KeyObject>> } |
  { signEvidence: RuntimeEvidenceSigner });
const observation = z.strictObject({ status: z.number().int().min(200).max(599).refine(status => status < 300 || status >= 400),
  value: z.json() });
const digest = (observations: unknown) => createHash("sha256").update(JSON.stringify(observations)).digest("hex");

/** Returns reuse Legacy Capture. */
export function reuseLegacyCapture(session: string, operation: "capture" | "replay-capture" = "capture"): Capture {
  return async screen => {
    const result = await requestLegacy(session, operation, screen);
    if (result.status !== 200) throw new Error("The existing legacy session cannot capture this screen.");
    return result.evidence;
  };
}

/** Returns produce Signed Parity. */
export async function produceSignedParity(identity: CandidateBinding, cases: Cases, config: Config) {
  if (identity.imageDigest !== config.observedImageDigest || !Number.isFinite(config.minSsim) || config.minSsim <= 0 || config.minSsim > 1 ||
      !cases.screen.length || !cases.api.length || (!cases.db.length && !config.allowMissingDb) ||
      Object.values(cases).some(group => new Set(group.map(item => item.id)).size !== group.length))
    throw new Error("Live verification requires a pinned candidate and complete case definitions.");
  for (const check of cases.db) if (!config.canMutate(check.id)) throw new Error("Database mutation has not been approved.");
  const screens = [];
  for (const { id, screen } of cases.screen) {
    const [reference, actual] = await Promise.all([config.legacyCapture(screen), config.targetCapture(screen)]);
    const scored = screenVerdict(reference, actual, config.minSsim);
    if (!scored.passed) throw new Error("Screen parity did not pass DOM, text and SSIM comparison.");
    screens.push({ id, ...scored, captureSha256: digest([reference, actual]) });
  }
  const api = [];
  for (const check of cases.api) {
    const [legacy, target] = (await Promise.all([check.legacy(), check.target()])).map(value => observation.parse(value));
    if (!legacy || !target || (check.expectedStatus !== undefined && legacy.status !== check.expectedStatus) || !isDeepStrictEqual(legacy, target))
      throw new Error("API response status or body did not match.");
    api.push({ id: check.id, status: legacy.status, responseSha256: digest(legacy.value) });
  }
  const db = [];
  for (const check of cases.db) {
    const snapshots = { legacy: [] as string[], target: [] as string[] };
    const result = await compareMutation({ ...check, snapshot: async side => {
      const rows = await check.snapshot(side);
      snapshots[side].push(digest(rows));
      return rows;
    } });
    if (!result.passed || !Object.values(result.legacy).some(Boolean)) throw new Error("Database changes were empty or did not match.");
    db.push({ ...result, snapshots });
  }
  const signer: RuntimeEvidenceSigner = "signEvidence" in config ? config.signEvidence :
    async (verifier, candidate, image, tests, hash) => signRuntimeEvidence(verifier, candidate, image, tests, hash, config.keys[verifier]);
  return Promise.all([
    signer("stagehand-screen", identity, config.observedImageDigest, cases.screen.map(item => item.name), digest(screens)),
    signer("api-parity", identity, config.observedImageDigest, cases.api.map(item => item.name), digest(api)),
    ...(db.length ? [signer("postgres-db-diff", identity, config.observedImageDigest, cases.db.map(item => item.name), digest(db))] : []),
  ]);
}
