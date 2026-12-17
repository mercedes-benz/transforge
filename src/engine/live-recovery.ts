// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { changedPaths, gitAsync, writeJson } from "./fsutil.ts";
import { replayDigest, type readReplayApproval } from "./legacy-replay-review.ts";
import type { recordLegacyPlan } from "./legacy-plan-stage.ts";
import type { readNfrContract } from "./nfr-contract.ts";
import type { waitForOperatorDecisions } from "./operator-decisions.ts";
import { assertLegacyContract, contractDigest, frozenFile } from "./twin-contract-freeze.ts";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/);
const index = z.number().int().min(0).max(10000);
const cursor = z.strictObject({ through: index, verifyRound: index.optional(),
  priorFailures: z.array(z.array(z.string())).max(100).optional() });
export type LiveCursor = z.infer<typeof cursor> & { slicePlan: string[] };
const identity = z.strictObject({ runId: id, candidate: commit, sha256: sha });
export const liveRecovery = z.strictObject({ parent: identity, reviewSha256: sha, cursor });
export type LiveRecovery = z.infer<typeof liveRecovery>;
export const liveReviewStep = "enterprise:live-recovery-review";
export const liveFailureStep = "enterprise:live-recovery-failure";
const reviewFile = "receipts/live-recovery-review.json";
const failureFile = "receipts/live-recovery-failure.json";
const ledger = "inventory/generation-slices";
const numberFile = /^[1-9]\d*\.json$/;
const usageFile = /^\d{3,}-[\w-]+\.json$/;
const reviewedFiles = [frozenFile, "replay-allowlist.json",
  "inventory/business_inventory.json", "inventory/business-pack.json", "inventory/foss-mapping.json",
  "inventory/schema-structure-reconciled.json", "inventory/traceability-contract-reviewed.json",
  "inventory/replay-manifest-draft.json", "inventory/replay-discovery.json", "inventory/module-scope.json",
  "inventory-coverage-reviewed.json", "nfr_contract.json"];
type ReviewedPlan = Awaited<ReturnType<typeof waitForOperatorDecisions<Awaited<ReturnType<typeof recordLegacyPlan>>>>>;
type Review = { configSha256: string; owner: string; contractSha256: string; plan: ReviewedPlan;
  contract?: Awaited<ReturnType<typeof readNfrContract>>; replay: NonNullable<Awaited<ReturnType<typeof readReplayApproval>>>;
  initialSchema: ReviewedPlan["schema"] };
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function bytes(root: string, name: string, optional = false) {
  const file = path.join(root, name);
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 64_000_000 || await realpath(file) !== file)
      throw new Error("Invalid recovery evidence location or size.");
    return await readFile(file);
  } catch (error) {
    if (!optional || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
async function files(root: string, directory: string, pattern: RegExp) {
  const location = path.join(root, directory);
  try {
    if (await realpath(location) !== location) throw new Error("Invalid recovery evidence directory.");
    return (await readdir(location)).filter(name => pattern.test(name)).sort().map(name => directory + "/" + name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return [];
  }
}
async function manifest(root: string, names: string[]) {
  if (names.length > 20000) throw new Error("Recovery evidence exceeds the file limit.");
  const rows: Record<string, string> = {};
  for (const name of names) {
    const data = await bytes(root, name, true);
    if (data) rows[name] = digest(data);
  }
  return rows;
}
async function sealed(root: string, name: string, expected?: string) {
  const data = (await bytes(root, name))!;
  if (expected && digest(data) !== expected) throw new Error("Recovery checkpoint digest mismatch.");
  return { sha256: digest(data), value: JSON.parse(data.toString("utf8")) as unknown };
}
export async function sealLiveReview(root: string, review: Review) {
  await assertLegacyContract(root, review.owner, review.contractSha256);
  const filesToSeal = [...reviewedFiles, ...await files(root, "inventory/units", numberFile),
    ...await files(root, "receipts", /^operator-decisions-\d+\.json$/)];
  await writeJson(path.join(root, reviewFile), { ...review, files: await manifest(root, filesToSeal) });
  return (await sealed(root, reviewFile)).sha256;
}
export async function sealLiveFailure(root: string, runId: string, reviewSha256: string) {
  const target = path.join(root, "target");
  if (await realpath(target) !== target || changedPaths(target).length) return;
  const candidate = commit.parse(await gitAsync(target, ["rev-parse", "HEAD"]));
  const filesToSeal = [ledger + "/plan.json", ...await files(root, ledger, numberFile),
    ...await files(root, "receipts", usageFile), ...await files(root, "receipts/generation-step-revisions", numberFile),
    ...await files(root, "receipts/image-build", /^[a-f0-9]{40}\.json$/),
    ...await files(root, "receipts/deployment", /^[a-f0-9]{40}\.json$/)];
  await writeJson(path.join(root, failureFile), { candidate, reviewSha256, files: await manifest(root, filesToSeal) });
  return { runId, candidate, sha256: (await sealed(root, failureFile)).sha256 };
}

export function selectLiveRecovery(runId: string, steps: readonly { name: string; output: unknown; error: unknown }[],
  previous?: LiveRecovery) {
  const review = steps.findLast(step => step.name === liveReviewStep && !step.error);
  const checkpoint = steps.findLast(step => step.name === liveFailureStep && !step.error);
  const relevant = steps.slice(0, checkpoint ? steps.indexOf(checkpoint) : steps.length);
  const last = relevant.findLast(step => !/^status:|^legacy:stop$|^nfr:stop-twins$/.test(step.name));
  const generation = /^enterprise:(?:generate|parallel):([1-9]\d*)$/.exec(last?.name ?? "");
  const verification = /^enterprise:verify:(\d+)$/.exec(last?.name ?? "");
  const repair = last?.error ? /^enterprise:patch:(\d+)$/.exec(last.name) : null;
  const verified = repair ? relevant.findLast(step =>
    step.name === `enterprise:verify:${repair[1]}` && !step.error) : last;
  const verdict = z.object({ failures: z.array(z.string()).nonempty() }).safeParse(verified?.output);
  const round = verification && (last?.error || verdict.success) ? Number(verification[1]) :
    repair && verdict.success ? Number(repair[1]) : undefined;
  const priorFailures = round === undefined ? undefined : [
    ...previous?.cursor.priorFailures ?? [],
    ...relevant.filter(step => step !== verified && !step.error && /^enterprise:verify:\d+$/.test(step.name))
      .flatMap(step => {
        const parsed = z.object({ failures: z.array(z.string()) }).safeParse(step.output);
        return parsed.success ? [parsed.data.failures] : [];
      }),
  ];
  const failed = generation && last?.error ? { through: Number(generation[1]) - 1 } :
    round !== undefined && priorFailures?.length === round ? { through: 0, verifyRound: round, priorFailures } : undefined;
  const parsed = liveRecovery.safeParse({ parent: checkpoint?.output, reviewSha256: review?.output, cursor: failed });
  if (parsed.success && parsed.data.parent.runId === runId) return parsed.data;
}

const fileDigests = z.record(z.string(), sha);
const failureShape = z.strictObject({ candidate: commit, reviewSha256: sha, files: fileDigests });
function allowed(file: string) {
  return reviewedFiles.includes(file) || /^(?:inventory\/(?:units\/[1-9]\d*|generation-slices\/(?:[1-9]\d*|plan))|receipts\/(?:operator-decisions-\d+|\d{3,}-[\w-]+|generation-step-revisions\/[1-9]\d*|(?:image-build|deployment)\/[a-f0-9]{40}))\.json$/.test(file);
}

export async function restoreLiveRecovery(root: string, runId: string, recovery: LiveRecovery, configSha256: string, source: string) {
  const { parent, reviewSha256, cursor } = liveRecovery.parse(recovery);
  const base = await realpath(path.dirname(root));
  root = path.join(base, id.parse(runId));
  const previous = path.join(base, parent.runId);
  if (root === previous || await realpath(previous) !== previous) throw new Error("Invalid recovery parent.");
  const failure = failureShape.parse((await sealed(previous, failureFile, parent.sha256)).value);
  const review = z.object({ configSha256: sha, owner: id, contractSha256: sha, files: fileDigests, plan: z.json(), initialSchema: z.json(),
    contract: z.json().optional(), replay: z.json() }).parse((await sealed(previous, reviewFile, reviewSha256)).value);
  if (failure.candidate !== parent.candidate || failure.reviewSha256 !== reviewSha256 || configSha256 !== review.configSha256)
    throw new Error("Recovery project, playbook, assets, or candidate changed.");

  await mkdir(root, { recursive: true });
  if (await realpath(root) !== root) throw new Error("Invalid recovery child location.");
  const completed = Object.keys(failure.files).filter(file => file.startsWith(ledger + "/") && numberFile.test(path.basename(file)));
  const through = cursor.verifyRound === undefined ? cursor.through : completed.length;
  if (completed.length !== through || cursor.verifyRound !== undefined && !through)
    throw new Error("Recovery ledger does not match the failed step.");
  for (let i = 1; i <= through; i++) if (!failure.files[`${ledger}/${i}.json`]) throw new Error("Recovery ledger is not contiguous.");
  for (const [file, expected] of Object.entries({ ...review.files, ...failure.files })) {
    if (!allowed(file)) throw new Error("Unexpected recovery artifact.");
    const data = (await bytes(previous, file))!;
    if (digest(data) !== expected) throw new Error("Recovery artifact digest mismatch.");
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    if (await realpath(path.dirname(target)) !== path.dirname(target)) throw new Error("Invalid recovery destination.");
    await writeFile(target, data, { flag: "wx", mode: 0o600 }).catch(async error => {
      if (error.code !== "EEXIST" || digest((await bytes(root, file))!) !== expected) throw error;
    });
  }
  for (const [name, expected] of [["source", source], ["target", parent.candidate]] as const) {
    const from = path.join(previous, name), to = path.join(root, name);
    if (await realpath(from) !== from) throw new Error("Invalid recovery repository.");
    if (!await lstat(to).catch(error => { if (error.code !== "ENOENT") throw error; }))
      await gitAsync(root, ["-c", "core.hooksPath=/dev/null", "clone", "--no-local", "--no-checkout", "--", from, name]);
    if (await realpath(to) !== to) throw new Error("Invalid recovery checkout.");
    await gitAsync(to, ["-c", "core.hooksPath=/dev/null", "checkout", "--detach", expected]);
    if (await gitAsync(to, ["rev-parse", "HEAD"]) !== expected || changedPaths(to).length)
      throw new Error("Recovery checkout differs from the frozen commit.");
  }
  const approved = await assertLegacyContract(root, review.owner, review.contractSha256);
  const trusted = review as unknown as Review; // These values are covered by the parent's DBOS-recorded review digest.
  const { sha256: originalDigest, ...payload } = trusted.replay;
  if (approved.source !== source || approved.replayDigest !== trusted.replay.sha256 ||
      replayDigest(payload) !== originalDigest ||
      approved.nfrDigest !== trusted.contract?.sha256 || approved.inventoryDigest !== trusted.plan.inventorySha256 ||
      contractDigest(approved.schema) !== contractDigest(trusted.plan.schema) ||
      contractDigest(approved.entryPoints) !== contractDigest(trusted.plan.entryPoints) ||
      trusted.replay.blocking.length || trusted.plan.missingInputs.length ||
      !Object.values(trusted.plan.gates).every(gate => gate === "passed") ||
      contractDigest(approved.fossMapping) !== contractDigest(trusted.plan.decisions.fossMapping) ||
      contractDigest([approved.fileTrackAssignments]) !== contractDigest([trusted.plan.decisions.fileTrackAssignments]) ||
      contractDigest([approved.moduleCoverage]) !== contractDigest([trusted.plan.moduleCoverage]))
    throw new Error("Recovery evidence differs from the approved contract.");
  if (trusted.plan.units.some((_unit, i) => !review.files[`inventory/units/${i + 1}.json`]))
    throw new Error("Recovery context evidence is incomplete.");
  await writeJson(path.join(root, "receipts/live-recovery-parent.json"), { runId, ...recovery, through });
  const rebound = { ...payload, runId };
  const replay = { ...rebound, sha256: replayDigest(rebound) };
  await writeJson(path.join(root, "replay-manifest.json"), replay);
  const slicePlan = z.array(z.object({ id: sha })).min(1).parse((await sealed(root, ledger + "/plan.json")).value).map(row => row.id);
  return { review: trusted, cursor: { ...cursor, through, slicePlan }, replay };
}
