// Implements actions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { z } from "zod";
import { assertCatalogPair, catalogOwner, parseCatalogReference } from "../project/catalog-source.ts";
import { changedPaths } from "../engine/fsutil.ts";
import { generatedTargetFingerprint, isRecordedCandidate, isTuningRevision } from "../engine/provenance.ts";
import { runWorkflowName } from "../engine/run.ts";
import { twinRunOptions } from "../engine/run-options.ts";
import { twinGenerationWorkflowName } from "../engine/twin-generation.ts";
import { databaseUrlFromEnv } from "../esb/dbos.ts";
import { containedFile } from "./artifacts.ts";

/** Run Action. */
export const runAction = z.enum(["retry", "retry-failed-step", "promote", "resume", "source-only", "start-deferred-parity", "attest-sign-in"]);
/** Describes run Action. */
export type RunAction = z.infer<typeof runAction>;
/** Run Action Body. */
export const runActionBody = z.strictObject({ stateVersion: z.string().max(64).optional() });
type Step = { name: string; output: unknown; error: Error | null };
const revisionReceipt = z.object({ revision: z.string() });
const failureReceipt = z.object({ ok: z.literal(false), next: z.enum(["stagnated", "exhausted"]), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const promotionInput = z.object({ projectFile: z.string(), playbookFile: z.string(), options: twinRunOptions.optional() });

/** Returns lock Run Action. */
export async function lockRunAction<T>(id: string, request: () => Promise<T>) {
  const db = new Client({ ...databaseConnection(databaseUrlFromEnv()), ...databaseLimits() });
  await db.connect();
  try {
    await db.query("BEGIN");
    const { rows } = await db.query<{ acquired: boolean }>("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired", [`tf4:operator-action:${id}`]);
    if (!rows[0]?.acquired) return;
    const result = await request();
    await db.query("COMMIT");
    return result;
  } finally { await db.end(); }
}

/** Retry Provenance. */
export async function retryProvenance(repo: string, target: string, workflow: string, state: string, steps: Step[]) {
  const twin = workflow === twinGenerationWorkflowName;
  if (!twin && workflow !== runWorkflowName) return false;
  const revision = revisionReceipt.safeParse(steps.find(step => step.name === (twin ? "twin:prepare" : "prepare") && !step.error)?.output);
  if (!revision.success || !isTuningRevision(repo, revision.data.revision)) return false;
  if (twin) {
    return state === "SUCCESS" && steps.some(step => step.name === "twin:parity-failed" && !step.error) &&
      promotionProvenance(target, steps);
  }
  if (state !== "ERROR") return false;
  const validation = steps.findLastIndex(step => /^convert:.+:validate:\d+$/.test(step.name));
  const verdict = failureReceipt.safeParse(steps[validation]?.output);
  const turn = steps[validation - 1];
  if (!verdict.success || steps[validation]?.error || !turn || turn.error || turn.output !== true ||
    turn.name !== steps[validation]?.name.replace(":validate:", ":agent:")) return false;
  return await generatedTargetFingerprint(target).catch(() => undefined) === verdict.data.fingerprint;
}

/** Returns enterprise Retry Step. */
export function enterpriseRetryStep(workflow: string, state: string, steps: (Step & { functionID: number })[]) {
  if (workflow !== runWorkflowName || state !== "ERROR" ||
    !steps.some(step => step.name === "enterprise:generation-budget" && !step.error)) return;
  const failed = steps.findLast(step => step.error);
  if (!failed) {
    const last = steps.findLast(step => step.name !== "nfr:stop-twins");
    const verdict = z.object({ failures: z.array(z.string()).nonempty() }).safeParse(last?.output);
    if (last && /^enterprise:wave:\d+:verify:\d+$/.test(last.name) && verdict.success) return last.functionID;
    return;
  }
  if (/^enterprise:generate:\d+$/.test(failed.name)) return failed.functionID;
  const patch = /^(enterprise:wave:\d+):patch:(\d+)(?::[a-z-]+)?$/.exec(failed.name);
  if (patch) {
    const verify = `${patch[1]}:verify:${patch[2]}`;
    return steps.find(step => step.name === verify && !step.error)?.functionID ?? failed.functionID;
  }
}

/** Returns clean Retry Target. */
export function cleanRetryTarget(target: string) {
  try { return changedPaths(target).length === 0; }
  catch { return false; }
}

/** Returns legacy Blocked Before Generation. */
export function legacyBlockedBeforeGeneration(workflow: string, state: string, steps: Step[]) {
  if (workflow !== runWorkflowName || state !== "ERROR") return false;
  const plan = steps.findIndex(step => step.name === "inventory:deterministic-plan" && !step.error);
  const verdict = steps.findIndex(step => step.name === "inventory:go-rules-verdict" && !step.error);
  return plan >= 0 && verdict > plan &&
    steps.slice(verdict + 1).some(step => step.name === "status:blocked" && !step.error && step.output === "blocked") &&
    !steps.some(step => /^(?:enterprise:|convert:)/.test(step.name));
}

/** Returns promotion Provenance. */
export async function promotionProvenance(target: string, steps: Step[]) {
  return steps.some(step => /^twin:generate(?:-.+)?$/.test(step.name) && !step.error) &&
    isRecordedCandidate(target, steps.find(step => step.name === "twin:record-candidate" && !step.error)?.output);
}

/** Returns promotion Files. */
export async function promotionFiles(repo: string, input: unknown, env = process.env) {
  const parsed = promotionInput.safeParse(input);
  if (!parsed.success) return;
  assertCatalogPair(parsed.data.projectFile, parsed.data.playbookFile);
  const project = catalogOwner(parsed.data.projectFile, env);
  const [projectFile, playbookFile] = await Promise.all([
    project ? parsed.data.projectFile : containedFile(repo, path.relative(repo, parsed.data.projectFile)),
    project && parseCatalogReference(parsed.data.playbookFile) ? parsed.data.playbookFile :
      containedFile(repo, path.relative(repo, parsed.data.playbookFile)),
  ]);
  if (projectFile && playbookFile) return { projectFile, playbookFile, options: parsed.data.options };
}
