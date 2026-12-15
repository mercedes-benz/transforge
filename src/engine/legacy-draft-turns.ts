// Implements the turn mechanics of the legacy draft: preparing a sparse workspace, running one agent turn and committing its output.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { cp, lstat, mkdir, mkdtemp, readFile } from "node:fs/promises";
import path from "node:path";
import { AgentStepLimitExceeded, type Agent, type AgentResult, type AgentTurn } from "../agents/agent.ts";
import { restoreWorkspaceArchive } from "../agents/workspace-transfer.ts";
import { changedPaths, git, removeTree } from "./fsutil.ts";
import { legacyRepairScope } from "./legacy-prompt-fragments.ts";
import { copyTreeSettled, inspectDraft, publishSliceWorkspace, settledHead, settledStage, sliceWorkspaceFiles, sparseSliceWorkspace, staticWebAsset } from "./legacy-slice-workspace.ts";
import { appendCompileChecklist } from "./legacy-repair-prompt.ts";
import { type RecoveredTakeover } from "./takeover-step.ts";
import type { DraftStage, RepairMode } from "./legacy-draft-context.ts";

interface TurnSettings { stage: DraftStage; getAgent: () => Agent; target: string; drafts: string; budget: number; splitBudget?: number }

export function createTurns({ stage, getAgent, target, drafts, budget, splitBudget }: TurnSettings) {
  async function prepareTurn(label: string, prompt: string, modelSlot: "primary" | "secondary", input?: string, id?: string,
    related?: ReadonlySet<string>, wavePatch: RepairMode = false, writable?: string[]) {
    if (wavePatch === "compile-only") prompt = await appendCompileChecklist(prompt, stage.assets);
    const base = git(target, ["rev-parse", "HEAD"]);
    await mkdir(drafts, { recursive: true });
    const draft = await mkdtemp(path.join(drafts, `${label}-`));
    const context = input && (writable || id && related) ? path.join(input, "candidate") : undefined;
    const fileScope = context && writable ? { paths: new Set(writable), context } : undefined;
    if (fileScope) await mkdir(fileScope.context);
    const scope = related && await sparseSliceWorkspace(target, draft, related, wavePatch, fileScope, id ? context : undefined);
    if (scope && scope.hasCandidateContext) {
      prompt += "\n\nOther committed candidate files are mounted read-only under /work/input/candidate. " +
        "Consult only relevant files there, including existing build helpers and project scaffolding. " +
        "Refer to them in place; do not recreate them in the writable workspace. " +
        "Update shared files in the writable workspace only if the assigned slice requires it.";
    }
    if (wavePatch && scope) {
      prompt += await legacyRepairScope(stage.assets, [...scope.selected], wavePatch === "compile-only" || Boolean(fileScope),
        fileScope ? writable : undefined);
    }
    if (!scope) for (const name of ["backend", "web"]) {
      const from = path.join(target, name);
      if (await lstat(from).catch(() => undefined)) {
        await inspectDraft(from, name);
        await cp(from, path.join(draft, name), { recursive: true });
      }
    }
    const request: AgentTurn = { label, cwd: draft, prompt, modelSlot, ...(input && stage.scaling?.contextManifest && { contextManifest: true }),
      ...(input && { inputs: { contract: path.join(input, "contract"), legacy: path.join(input, "legacy"),
        ...(context && (fileScope || scope && scope.hasCandidateContext) && { candidate: context }) } }) };
    return { request, base, scope, fileScope, writable, id };
  }
  type PreparedOutput = Omit<Awaited<ReturnType<typeof prepareTurn>>, "request"> & { request: Pick<AgentTurn, "label" | "cwd"> };
  async function finishTurn(prepared: PreparedOutput, result: AgentResult | false | void,
    focused: boolean, recovered?: RecoveredTakeover, paths?: readonly string[]) {
    const { base, request: { label, cwd: draft }, scope, fileScope, writable, id } = prepared;
    if (!result && !recovered) return base;
    const { usage, stoppedForBudget, stoppedForStepLimit } = result || {};
    if (stoppedForBudget || usage && (usage.rawTokens > (splitBudget ?? budget) ||
        (splitBudget !== undefined && usage.rawTokens - (usage.cachedInputTokens ?? 0) > budget)))
      throw new Error(`Turn ${label} exceeded its token budget.`);
    if (stoppedForStepLimit) {
      if (focused) return base;
      throw new Error(`Turn ${label} exceeded its step limit.`);
    }
    const sources = await inspectDraft(draft);
    if (id) {
      let changed = false;
      for (const file of [...sources, ...(await sliceWorkspaceFiles(draft)).filter(item => staticWebAsset.test(item))]) {
        const old = await readFile(path.join(target, file)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
          return undefined;
        });
        if (!old || !old.equals(await readFile(path.join(draft, file)))) { changed = true; break; }
      }
      if (!changed) throw new Error(`Turn ${label} did not generate or modify any source files.`);
    }
    if (git(target, ["rev-parse", "HEAD"]) !== base) throw new Error("The enterprise draft base changed unexpectedly.");
    const stagePaths: string[] = [];
    if (scope) {
      if (fileScope && changedPaths(target).length) throw new Error("Cannot publish a file-scoped repair onto a dirty candidate.");
      await publishSliceWorkspace(draft, target, scope, paths);
      if (writable) {
        for (const file of writable) if (await lstat(path.join(target, file)).catch(() => undefined) || scope.previous.has(file)) stagePaths.push(file);
      } else for (const name of ["backend", "web"]) if (await lstat(path.join(target, name)).catch(() => undefined)) stagePaths.push(name);
    } else for (const name of ["backend", "web"]) {
      const output = path.join(draft, name);
      const folder = path.join(target, name);
      if (await lstat(folder).catch(() => undefined) || await lstat(output).catch(() => undefined)) stagePaths.push(name);
      await removeTree(folder);
      if (await lstat(output).catch(() => undefined)) await copyTreeSettled(output, folder);
    }
    if (stagePaths.length) await settledStage(target, stagePaths);
    if (fileScope && git(target, ["diff", "--cached", "--no-renames", "--name-only", "-z"]).split("\0")
      .some(file => file && !fileScope.paths.has(file))) throw new Error("File-scoped commit exceeds its allowlist.");
    if (!id && !git(target, ["diff", "--cached", "--name-only"])) return base;
    git(target, ["commit", "--quiet", "-m", `tf4: ${label}`, ...(id ? ["-m", JSON.stringify(recovered ? { id, recoveredByTakeover: true } : { id, usage })] : [])]);
    return settledHead(target, stagePaths);
  }
  async function turn(label: string, prompt: string, modelSlot: "primary" | "secondary", input?: string, id?: string,
    related?: ReadonlySet<string>, wavePatch: RepairMode = false, focused = false, writable?: string[], recovered?: RecoveredTakeover) {
    const prepared = await prepareTurn(label, prompt, modelSlot, input, id, related, wavePatch, writable);
    if (recovered) await restoreWorkspaceArchive(prepared.request.cwd, recovered.archive, recovered.sha256);
    await stage.verifyContract?.();
    const result = !recovered && await getAgent().run(prepared.request, { perTurnRawTokens: budget }).catch(error => {
      if (!focused || !(error instanceof AgentStepLimitExceeded)) throw error;
    });
    return finishTurn(prepared, result, focused, recovered);
  }
  return { prepareTurn, finishTurn, turn };
}
