// Runs the optional architecture layout turn over frozen architecture evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { constants } from "node:fs";
import { mkdir, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { presentationModel, renderArchitecturePresentation } from "../../modules/doc-runner/architecture-presentation.ts";
import { AgentRunQuiescenceUnverified, InterruptedAgentTurn, type Agent } from "../agents/agent.ts";
import { architecturePresentationSkill, legacyArchitecturePresentationSkill, renderPrompt, validatePlaybookSkill, type ReceiptAsset } from "../agents/assets.ts";

const manifest = z.object({ baseline: presentationModel.optional(), candidate: presentationModel.optional() });

export async function presentArchitecture(runDir: string, side: "baseline" | "candidate", budget: number,
  agent: Agent, assets?: ReceiptAsset[], suffix = "") {
  const label = `architecture-presentation-${side}${suffix}`;
  const workspace = path.join(runDir, label);
  const inputFile = path.join(runDir, `${label}-input.json`);
  const output = `architecture-${side}-presentation.svg`;
  const destination = path.join(runDir, output);
  const modelFile = path.join(runDir, "architecture-model.json");
  try {
    await rm(destination, { force: true });
    const all = manifest.parse(JSON.parse(await readFile(modelFile, "utf8")));
    const model = all[side];
    if (!model?.components.length || model.side !== side) return { status: "skipped", reason: "No architecture evidence." };
    const skill = assets?.find(asset => asset.path === architecturePresentationSkill || asset.path === legacyArchitecturePresentationSkill)?.contents;
    if (!skill) return { status: "skipped", reason: "No recorded presentation skill." };
    validatePlaybookSkill(skill, "architecture-presentation", true);
    const prompt = await renderPrompt("architecture-presentation", { side, skill: skill.replace(/^---[\s\S]*?\r?\n---\r?\n/, "") }, assets);
    await rm(workspace, { recursive: true, force: true });
    await mkdir(workspace);
    await writeFile(inputFile, JSON.stringify(model));
    const turn = await agent.run({ label, prompt, cwd: workspace, modelSlot: "primary",
      inputs: { "architecture-model.json": inputFile } }, { perTurnRawTokens: budget });
    if (turn.stoppedForBudget || turn.stoppedForStepLimit) return { status: "skipped", reason: "Presentation turn limit reached." };
    if (await realpath(workspace) !== workspace) throw new Error("Invalid presentation workspace.");
    const plan = await open(path.join(workspace, "layout.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await plan.stat();
      if (!info.isFile() || info.size > 65536) throw new Error("Invalid architecture layout file.");
      await writeFile(destination, renderArchitecturePresentation(model, JSON.parse(await plan.readFile("utf8"))), { flag: "wx" });
    } finally { await plan.close(); }
    return { status: "rendered", artifact: output };
  } catch (error) {
    if (error instanceof InterruptedAgentTurn || error instanceof AgentRunQuiescenceUnverified) throw error;
    return { status: "skipped", reason: "Presentation could not be generated or validated." };
  } finally {
    await rm(inputFile, { force: true }).catch(() => {});
  }
}
