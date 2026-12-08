// Implements legacy replay review.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { screenPath } from "../project/parity-schema.ts";
import { mutationDefinition } from "./legacy-mutation-definition.ts";

/** Defines replay Waiting. */
export const replayWaiting = "waiting_replay_manifest";
/** Defines replay Topic. */
export const replayTopic = "replay_manifest";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const actionId = z.string().regex(/^action:[a-f0-9]{64}$/);
const screenId = z.string().regex(/^screen:[a-f0-9]{64}$/);
const selector = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}]+$/u);
const screenMapping = z.strictObject({ actionId, screenId, legacyPath: screenPath, targetPath: screenPath, selector });
const renderedAction = z.strictObject({ actionId, screenId, legacyPath: screenPath, targetPath: screenPath,
  legacyAnchor: selector, targetAnchor: selector, legacyMessages: selector, targetMessages: selector });
const actionMapping = renderedAction.extend({
  kind: z.literal("rendered-get"), targetApiRoute: screenPath,
});
const submission = z.strictObject({
  stateVersion: hash, draftSha256: hash, discoverySha256: hash,
  screenMappings: z.array(screenMapping).max(2000), actionMappings: z.array(renderedAction).max(2000),
  mutations: z.array(mutationDefinition).max(2000).default([]),
});
/** Defines replay Submission. */
export const replaySubmission = submission;
const receiptSchema = submission.extend({
  version: z.literal(2), runId: z.string(), by: z.string().min(1), at: z.iso.datetime(),
  actionMappings: z.array(actionMapping).max(2000),
  blocking: z.array(z.union([actionId, screenId])),
});
const stored = receiptSchema.extend({ sha256: hash });
const cite = z.object({ path: z.string(), line: z.number().int().positive() });
const draftSchema = z.object({ version: z.literal(1), sha256: hash,
  actions: z.array(z.object({ id: actionId, strutsPath: z.string().nullable(), source: z.array(cite), targetApiRoute: screenPath,
    proposedDiscoveryPaths: z.array(screenPath), forwardScreenIds: z.array(screenId).default([]) })),
  screens: z.array(z.object({ id: screenId, source: z.array(cite) })),
});
const discoverySchema = z.object({ version: z.literal(1), sha256: hash, draftSha256: hash,
  candidates: z.array(z.object({ actionId, screenId, path: screenPath, anchors: z.array(selector) })),
});

/** Defines replay Digest. */
export const replayDigest = (payload: object) => createHash("sha256").update(JSON.stringify(payload)).digest("hex");
/** Returns checked Replay Json. */
export async function checkedReplayJson(file: string) {
  const input = z.looseObject({ sha256: hash }).parse(JSON.parse(await readFile(file, "utf8")));
  const { sha256, ...data } = input;
  if (sha256 !== replayDigest(data)) throw new Error("Replay manifest integrity check failed.");
  return input;
}

/** Read Replay Draft. */
export async function readReplayDraft(root: string) {
  return draftSchema.parse(await checkedReplayJson(path.join(root, "inventory", "replay-manifest-draft.json")));
}

/** Returns replay Inputs. */
export async function replayInputs(root: string) {
  const [draft, discovery] = await Promise.all([
    readReplayDraft(root),
    checkedReplayJson(path.join(root, "inventory", "replay-discovery.json")).then(value => discoverySchema.parse(value)),
  ]);
  if (discovery.draftSha256 !== draft.sha256) throw new Error("Replay discovery belongs to a different draft.");
  const actions = new Map(draft.actions.map(action => [action.id, action]));
  const screens = new Set(draft.screens.filter(screen => screen.source.length).map(screen => screen.id));
  const actionProposals = discovery.candidates.flatMap(candidate => {
    const action = actions.get(candidate.actionId);
    return action?.source.length && screens.has(candidate.screenId) &&
      action.proposedDiscoveryPaths.includes(candidate.path) && action.forwardScreenIds.includes(candidate.screenId) &&
      candidate.anchors.length
      ? [{ ...candidate, kind: "rendered-get" as const, targetApiRoute: action.targetApiRoute, source: action.source }]
      : [];
  });
  return { draft, discovery, actionProposals };
}

/** Returns approve Replay. */
export function approveReplay(inputs: Awaited<ReturnType<typeof replayInputs>>, id: string,
  input: z.infer<typeof replaySubmission>, by: string, at: string) {
  const { draft, discovery, actionProposals } = inputs;
  if (input.draftSha256 !== draft.sha256 || input.discoverySha256 !== discovery.sha256 ||
      new Set(input.screenMappings.map(item => item.screenId)).size !== input.screenMappings.length ||
      new Set(input.actionMappings.map(item => item.actionId)).size !== input.actionMappings.length) return;
  const actions = new Set(draft.actions.map(item => item.id));
  const screens = new Set(draft.screens.map(item => item.id));
  for (const row of input.screenMappings) {
    if (!actions.has(row.actionId) || !screens.has(row.screenId) ||
        !discovery.candidates.some(item => item.actionId === row.actionId && item.screenId === row.screenId && item.path === row.legacyPath)) return;
  }
  for (const item of input.screenMappings) screens.delete(item.screenId);
  const actionMappings = [];
  for (const row of input.actionMappings) {
    const proposal = actionProposals.find(item => item.actionId === row.actionId && item.screenId === row.screenId &&
      item.path === row.legacyPath && item.anchors.includes(row.legacyAnchor));
    if (!proposal || screens.has(row.screenId)) return;
    actions.delete(row.actionId);
    actionMappings.push({ ...row, kind: proposal.kind, targetApiRoute: proposal.targetApiRoute });
  }
  const declaredActions = new Map(draft.actions.map(action => [action.id, action]));
  for (const item of input.mutations) {
    const declared = declaredActions.get(item.actionId);
    if (!actions.delete(item.actionId) || !declared?.strutsPath || !declared.source.length ||
      !item.legacy.path.endsWith(`${declared.strutsPath}.do`) || item.target.path !== declared.targetApiRoute) return;
  }
  const payload = receiptSchema.parse({ version: 2, runId: id, by, at, ...input,
    actionMappings, blocking: [...actions, ...screens].sort() });
  return { ...payload, sha256: replayDigest(payload) };
}

const receiptFile = (root: string) => path.join(root, "replay-manifest.json");
/** Read Replay Approval. */
export async function readReplayApproval(root: string, id: string) {
  try {
    const receipt = stored.parse(await checkedReplayJson(receiptFile(root)));
    if (receipt.runId !== id) throw new Error("Replay approval belongs to a different run.");
    return receipt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Save Replay Approval. */
export async function saveReplayApproval(root: string, receipt: z.infer<typeof stored>) {
  await writeFile(receiptFile(root), JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
}
