// Implements salvage stage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { cp, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { iterationDecision } from "../../modules/decision-rules/index.ts";
import { BudgetExceeded, type Agent } from "../agents/agent.ts";
import { executionPolicy } from "../config/env.ts";
import { checkSalvage } from "../checks/salvage.ts";
import type { BrowserBlocks } from "../blocks/browser.ts";
import type { Peers } from "../checks/crossref.ts";
import type { ResolvedProject } from "../project/resolve.ts";
import { writeContactSheet } from "./contact-sheet.ts";
import { removeTree, writeJson } from "./fsutil.ts";
import { salvagePrompt, summarizeSalvage } from "./prompts.ts";
import type { Stage, SalvageSummary } from "./types.ts";

/** Agent decode → independent check, retrying with the check's errors; returns the verified summary. */
export async function salvageStage(stage: Stage, resolved: ResolvedProject, runDir: string, agent: Agent, only: string[] | undefined,
  reuse: { runDir: string; redo: string[] } | undefined, blocks: BrowserBlocks): Promise<SalvageSummary> {
  const { project } = resolved;
  const playbook = { ...resolved.playbook, salvage: { categories: resolved.playbook.salvage.categories.filter(item => !only || only.includes(item.id)) } };
  const summary: SalvageSummary = { counts: {}, hashes: {}, mediaHashes: [], summaries: {}, failures: {} };
  const sourceRoot = path.join(runDir, "source");
  const read = async (file: string) => readFile(path.join(sourceRoot, file)).catch(() => undefined);
  const maxAgentRetries = executionPolicy().limits.salvageRetries;
  const decide = (attempt: number, passed: boolean) => iterationDecision({
    iteration: attempt + 1, passed, maxIterations: maxAgentRetries + 1, repeatedRounds: 0, stagnationWindow: 0,
  });
  for (const category of playbook.salvage.categories) {
    const declared = project.salvage.sources[category.id] ?? [];
    const workspace = path.join(runDir, "salvage", category.id);
    let errors: string[] = [];
    let verified = false;
    const peerFiles: string[] = [];
    const peers: Peers = {};
    for (const [role, peerId] of Object.entries(category.uses ?? {})) {
      const peer = resolved.playbook.salvage.categories.find(item => item.id === peerId);
      if (!peer || summary.failures[peerId] || !summary.counts[peerId]) continue;
      peers[role as keyof Peers] = JSON.parse(await readFile(path.join(runDir, "salvage", peerId, peer.output), "utf8"));
      const copy = path.join(workspace, "peers", `${peerId}.json`);
      await mkdir(path.dirname(copy), { recursive: true });
      await cp(path.join(runDir, "salvage", peerId, peer.output), copy);
      peerFiles.push(`peers/${peerId}.json`);
    }
    const options = { minLinkedRooms: category.minLinkedRooms, tileTypeMask: category.tileTypeMask };
    const record = async (check: Awaited<ReturnType<typeof checkSalvage>>) => {
      summary.counts[category.id] = check.counts;
      summary.hashes[category.id] = check.hash ?? "";
      const output = JSON.parse(await readFile(path.join(workspace, category.output), "utf8")) as { frames?: { sha256: string }[] };
      if (category.kind === "images") summary.mediaHashes.push(...(output.frames ?? []).map(frame => frame.sha256));
      summary.summaries[category.id] = summarizeSalvage(category.id, output);
    };
    if (reuse && !reuse.redo.includes(category.id)) {
      const reused = await stage.run(`salvage:${category.id}:reuse`, async () => {
        await removeTree(workspace);
        await cp(path.join(reuse.runDir, "salvage", category.id), workspace, { recursive: true });
        return checkSalvage({ workspace, category: category.id, kind: category.kind, output: category.output,
          declared, read, definitionPattern: category.definitionPattern, options, peers, frameAttribute: category.frameAttribute });
      });
      if (reused.ok) { await record(reused); verified = true; } else errors = reused.problems;
    }
    for (let attempt = 0; !verified; attempt++) {
      const turn = await stage.run(`salvage:${category.id}:agent:${attempt}`, async () => {
        for (const file of declared) { await mkdir(path.dirname(path.join(workspace, "source", file)), { recursive: true }); await cp(path.join(sourceRoot, file), path.join(workspace, "source", file)); }
        await mkdir(path.join(workspace, "salvaged", category.id), { recursive: true });
        try {
          await agent.run({ label: `salvage-${category.id}-${attempt}`, cwd: workspace,
            prompt: await salvagePrompt(category, declared, errors, peerFiles, stage.assets,
              category.id === resolved.playbook.interactiveParity?.inventory ? resolved.project.parityReadOnlyPaths : undefined) }, { perTurnRawTokens: 0 });
          return { ok: true, error: "" };
        } catch (error) {
          if (error instanceof BudgetExceeded) return { ok: false, error: error.message };
          throw error;
        }
      });
      if (!turn.ok) { errors = [turn.error]; break; }
      const check = await stage.run(`salvage:${category.id}:check:${attempt}`, async () => {
        const result = await checkSalvage({ workspace, category: category.id, kind: category.kind, output: category.output,
          declared, read, definitionPattern: category.definitionPattern, options, peers, frameAttribute: category.frameAttribute });
        return { ...result, next: await decide(attempt, result.ok) };
      });
      errors = check.problems;
      const next = check.next ?? await decide(attempt, check.ok);
      if (next === "passed") { verified = true; await record(check); }
      if (next !== "retry") break;
    }
    if (!verified) summary.failures[category.id] = `Failed the independent check or budget after up to ${maxAgentRetries} retries: ${errors.join(" ")}`;
  }
  return stage.run("salvage:assemble", async () => {
    const out = path.join(runDir, "salvaged");
    for (const category of playbook.salvage.categories.filter(item => !summary.failures[item.id])) {
      const workspace = path.join(runDir, "salvage", category.id);
      await mkdir(path.dirname(path.join(out, path.basename(category.output))), { recursive: true });
      await cp(path.join(workspace, category.output), path.join(out, path.basename(category.output)));
      await cp(path.join(workspace, "salvaged", category.id), path.join(out, category.id), { recursive: true }).catch(() => undefined);
    }
    await writeJson(path.join(runDir, "salvage-summary.json"), summary);
    await writeContactSheet(runDir, summary, playbook.salvage.categories.filter(item => !summary.failures[item.id]).map(item => item.id), blocks);
    return summary;
  });
}
