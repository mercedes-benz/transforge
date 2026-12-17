// Implements batched parallel repair: one file-scoped turn per route group of failing screens, committed in group order.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Agent, AgentResult, AgentTurn, TurnLimits } from "../agents/agent.ts";
import { parityAggregateFile } from "../checks/parity-aggregate.ts";
import { renderParityDiff, screenDir } from "../checks/parity-diff.ts";
import { dedupeId, sharedBus } from "../esb/bus/index.ts";
import { changedPaths, git } from "./fsutil.ts";
import { entryHandler } from "./legacy-entry-points.ts";
import { repairLayoutInstructions } from "./legacy-layout-inputs.ts";
import { validateParallelOutputs } from "./legacy-parallel-slices.ts";
import { overlaps } from "./legacy-slice-scheduler.ts";
import { parityDiagnosticPrefix } from "./legacy-wiring-stage.ts";
import type { sparseSliceWorkspace } from "./legacy-slice-workspace.ts";
import type { SlicePlan } from "./legacy-slices.ts";
import type { Stage } from "./types.ts";

const aggregateFile = z.object({ version: z.literal(1), candidateSha: z.string(), groups: z.array(z.object({
  routeGroup: z.string().max(80), screens: z.array(z.string().max(500)).min(1).max(200) })).max(100) });
export interface RepairGroup { routeGroup: string; screens: string[]; files: string[] }
type Scope = Awaited<ReturnType<typeof sparseSliceWorkspace>>;
interface Prepared { request: AgentTurn; base: string; scope?: Scope; fileScope?: { paths: Set<string>; context: string } }
export interface BatchedRepair {
  stage: Pick<Stage, "run" | "assets" | "scaling"> & { verifyContract?: () => Promise<void> };
  runDir: string; target: string; plan: SlicePlan; agent: Agent; round: number; turnLimits: TurnLimits; batchLimit: number;
  verdict: { patchable: boolean; compilation?: unknown[]; verificationBlocked?: string; diagnostics?: { message: string }[] };
  prepareTurn(label: string, prompt: string, slot: "secondary", input: string, id: undefined, related: ReadonlySet<string>,
    wavePatch: "diagnostics-only", writable: string[]): Promise<Prepared>;
  finishTurn(prepared: { base: string; request: { label: string; cwd: string }; scope: Scope; fileScope: { paths: Set<string>; context: string };
    writable: string[]; id: undefined }, result: AgentResult, focused: false, recovered: undefined, paths: readonly string[]): Promise<string>;
  prompt(failures: string[]): Promise<string>;
  mount(input: string): Promise<void>;
  suffix: string;
  provision(): Promise<void> | undefined;
}

/** Maps each route group of failing screens to the files that may change; undefined when any screen is unmapped or two groups overlap. */
export function planRepairGroups(plan: SlicePlan, groups: { routeGroup: string; screens: string[] }[]): RepairGroup[] | undefined {
  const screens = new Map(plan.entryPoints.screens.map(screen => [screen.unit, screen]));
  const actions = new Map<string, SlicePlan["entryPoints"]["actions"]>();
  for (const action of plan.entryPoints.actions) actions.set(action.api.route, [...actions.get(action.api.route) ?? [], action]);
  const planned: RepairGroup[] = [];
  for (const group of groups) {
    const files = new Set<string>();
    for (const id of group.screens) {
      const screen = screens.get(id);
      if (!screen) return;
      files.add(screen.file);
      for (const api of screen.requiredApi) {
        files.add(api.file);
        for (const action of actions.get(api.route) ?? []) { files.add(entryHandler(action).file); files.add(action.api.file); }
      }
    }
    planned.push({ routeGroup: group.routeGroup, screens: [...group.screens], files: [...files].sort() });
  }
  const all = planned.flatMap(group => group.files.map(file => ({ group: group.routeGroup, file })));
  for (const [index, left] of all.entries())
    if (all.slice(index + 1).some(right => right.group !== left.group && overlaps(left.file, right.file))) return;
  return planned;
}

/** Truncates to the batch capacity by merging the overflow into the last member; the groups are disjoint, so merging never overlaps. */
export function fitRepairGroups(groups: RepairGroup[], capacity: number): RepairGroup[] | undefined {
  if (capacity < 2 || groups.length < 2) return;
  if (groups.length <= capacity) return groups;
  const head = groups.slice(0, capacity - 1), tail = groups.slice(capacity - 1);
  const last = tail.at(-1)!;
  return [...head, { routeGroup: last.routeGroup, screens: tail.flatMap(group => group.screens), files: [...new Set(tail.flatMap(group => group.files))].sort() }];
}

async function failuresFor(runDir: string, group: RepairGroup) {
  return Promise.all(group.screens.map(async id => {
    const dir = screenDir(id);
    const diff = await readFile(path.join(runDir, "inventory", "parity-diff", `${dir}.json`), "utf8").then(text => JSON.parse(text), () => undefined);
    return `${parityDiagnosticPrefix} for screen ${id} in route group ${group.routeGroup}.` +
      (diff ? `\n${renderParityDiff(diff)}\nCompare with /work/input/contract/legacy-ui/${dir}/page.html, styles.css and nodes.json.` : "");
  }));
}

/** Returns true when the failing screens were repaired in one batch; false leaves today's single repair turn to run. */
export async function batchedRepair(c: BatchedRepair): Promise<boolean> {
  const { stage, agent, verdict, runDir, target, round } = c;
  if (!stage.scaling?.batchedRepair || c.batchLimit < 2 || !agent.runBatch || !agent.batchCapacity || !verdict.patchable ||
      verdict.verificationBlocked || verdict.compilation?.length || verdict.diagnostics?.some(row => !row.message.startsWith(parityDiagnosticPrefix))) return false;
  const head = git(target, ["rev-parse", "HEAD"]);
  const aggregate = aggregateFile.safeParse(await readFile(parityAggregateFile(runDir, head), "utf8").then(text => JSON.parse(text), () => undefined));
  if (!aggregate.success || aggregate.data.candidateSha !== head || aggregate.data.groups.length < 2) return false;
  const planned = planRepairGroups(c.plan, aggregate.data.groups);
  if (!planned) return false;
  const groups = await stage.run(`enterprise:patch-plan:${round}`, async () => fitRepairGroups(planned, await agent.batchCapacity!(c.turnLimits)) ?? null);
  if (!groups) return false;
  if (stage.scaling.esb) for (const group of groups) void sharedBus().then(bus => bus?.publish("repair.dispatch", path.basename(runDir),
    { candidateSha: head, round, routeGroup: group.routeGroup, screens: group.screens.slice(0, 200), files: group.files.slice(0, 400) },
    dedupeId(path.basename(runDir), "repair", head, round, group.routeGroup))).catch(() => {});
  const batch = await stage.run(`enterprise:patch-batch:${round}`, async () => {
    await c.provision();
    if (changedPaths(target).length) throw new Error("Cannot dispatch repairs onto a dirty candidate.");
    await stage.verifyContract?.();
    const prepared = await Promise.all(groups.map(async (group, index) => {
      const input = await mkdtemp(path.join(runDir, "enterprise-patch-context-"));
      await Promise.all(["contract", "legacy"].map(name => mkdir(path.join(input, name))));
      await c.mount(input);
      const failures = await failuresFor(runDir, group);
      const prompt = await c.prompt(failures) + await repairLayoutInstructions(runDir, input, failures.map(message => ({ message })), stage.assets) + c.suffix;
      return c.prepareTurn(`enterprise-patch-${round}-group-${index + 1}`, prompt, "secondary", input, undefined, new Set(group.files), "diagnostics-only", group.files);
    }));
    const results = await agent.runBatch!(prepared.map(item => item.request), c.turnLimits);
    const output = await validateParallelOutputs(target, prepared.map(({ request, scope }) => ({ draft: request.cwd, previous: scope!.previous, selected: scope!.selected })), true);
    return prepared.map((item, index) => ({ label: item.request.label, cwd: item.request.cwd, context: item.fileScope!.context, files: groups[index]!.files,
      previous: [...item.scope!.previous], selected: [...item.scope!.selected], hasCandidateContext: item.scope!.hasCandidateContext,
      paths: output[index]!, result: { ...results[index]!, lastMessage: "" } }));
  });
  for (const item of batch) {
    await stage.verifyContract?.();
    const files = new Set(item.files);
    await c.finishTurn({ base: git(target, ["rev-parse", "HEAD"]), request: { label: item.label, cwd: item.cwd },
      scope: { previous: new Set(item.previous), selected: new Set(item.selected), writable: files, hasCandidateContext: item.hasCandidateContext },
      fileScope: { paths: files, context: item.context }, writable: item.files, id: undefined }, item.result, false, undefined, item.paths);
  }
  return true;
}
