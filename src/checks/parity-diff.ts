// Computes and renders a structured diff between legacy and target screen captures.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import { writeJson } from "../engine/fsutil.ts";
import { buildAggregate, writeAggregate, type ParityAggregateContext } from "./parity-aggregate.ts";

const listed = 25;
type Rect = [number, number, number, number];
type Node = { tag: string; parent?: string; role?: string | null; rect: Rect };
/** Describes one differing position in the visible element sequence. */
export type NodeMismatch = { index: number; legacy?: Node; target?: Node };
/** Describes how a target screen differs from its legacy reference. */
export type ParityDiff = { screenId: string; ssim: number; minSsim: number; dom: number; textMatches: boolean;
  legacyNodes: number; targetNodes: number; mismatches: NodeMismatch[]; missingTags: Record<string, number>; extraTags: Record<string, number> };

/** Returns the directory name used for a screen's layout context and diff. */
export const screenDir = (screenId: string) => createHash("sha256").update(screenId).digest("hex").slice(0, 16);

const compact = (value: unknown): Node[] => (Array.isArray(value) ? value : []).slice(0, 2000).flatMap(item => {
  const node = item as { tag?: unknown; parent?: unknown; role?: unknown; rect?: unknown };
  if (typeof node.tag !== "string") return [];
  const rect = Array.isArray(node.rect) && node.rect.length === 4 ? node.rect.map(Number) as Rect : [0, 0, 0, 0] as Rect;
  return [{ tag: node.tag.slice(0, 32), ...(typeof node.parent === "string" && { parent: node.parent.slice(0, 32) }),
    role: typeof node.role === "string" ? node.role.slice(0, 40) : null, rect: rect.map(Math.round) as Rect }];
});
const histogram = (nodes: Node[]) => {
  const counts = new Map<string, number>();
  for (const node of nodes) counts.set(node.tag, (counts.get(node.tag) ?? 0) + 1);
  return counts;
};
const surplus = (left: Map<string, number>, right: Map<string, number>) => Object.fromEntries([...left]
  .map(([tag, count]) => [tag, count - (right.get(tag) ?? 0)] as const).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]).slice(0, 20));

/** Compares the visible element sequences of two captures. */
export function screenDiff(screenId: string, reference: unknown, actual: unknown, scores: { ssim: number; dom: number; io: boolean }, minSsim: number): ParityDiff {
  const legacy = compact((reference as { nodes?: unknown } | undefined)?.nodes), target = compact((actual as { nodes?: unknown } | undefined)?.nodes);
  const mismatches: NodeMismatch[] = [];
  for (let index = 0; index < Math.max(legacy.length, target.length) && mismatches.length < listed; index++) {
    const left = legacy[index], right = target[index];
    if (!left || !right || left.tag !== right.tag || left.parent !== right.parent || left.role !== right.role)
      mismatches.push({ index, ...(left && { legacy: left }), ...(right && { target: right }) });
  }
  return { screenId, ssim: scores.ssim, minSsim, dom: scores.dom, textMatches: scores.io, legacyNodes: legacy.length, targetNodes: target.length,
    mismatches, missingTags: surplus(histogram(legacy), histogram(target)), extraTags: surplus(histogram(target), histogram(legacy)) };
}

const describe = (node?: Node) => node ? `${node.parent ? `${node.parent}>` : ""}${node.tag}${node.role ? `[${node.role}]` : ""} @${node.rect.join(",")}` : "(none)";
const tags = (counts: Record<string, number>) => Object.entries(counts).map(([tag, count]) => `${tag}x${count}`).join(", ") || "none";

/** Renders a diff compactly for repair diagnostics. */
export function renderParityDiff(diff: ParityDiff, limit = 3000) {
  const head = `Legacy has ${diff.legacyNodes} visible nodes, target ${diff.targetNodes}; SSIM ${diff.ssim.toFixed(3)} (minimum ${diff.minSsim}), ` +
    `DOM score ${diff.dom}, text ${diff.textMatches ? "matches" : "differs"}. Tags missing from target: ${tags(diff.missingTags)}. Extra in target: ${tags(diff.extraTags)}.`;
  const lines = diff.mismatches.slice(0, 15).map(item => `#${item.index} legacy ${describe(item.legacy)} | target ${describe(item.target)}`);
  return [head, ...lines].join("\n").slice(0, limit);
}

/** Persists screen diffs (and, for a sharded collection, their aggregate) for the operator and repair turns, then rethrows the original error. */
export async function persistParityDiff(runDir: string, error: unknown, aggregate?: ParityAggregateContext): Promise<never> {
  const { diff, diffs, failedScreens } = (error ?? {}) as { diff?: ParityDiff; diffs?: ParityDiff[]; failedScreens?: string[] };
  for (const item of diffs ?? []) await writeJson(path.join(runDir, "inventory", "parity-diff", `${screenDir(item.screenId)}.json`), item).catch(() => undefined);
  if (aggregate && diffs) await writeAggregate(runDir, buildAggregate(aggregate.candidateSha, failedScreens ?? diffs.map(item => item.screenId), diffs, aggregate.groupOf)).catch(() => undefined);
  if (diff) await writeJson(path.join(runDir, "inventory", "parity-diff", `${screenDir(diff.screenId)}.json`), diff).catch(() => undefined);
  throw error;
}
