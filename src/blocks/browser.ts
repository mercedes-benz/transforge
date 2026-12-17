// Implements browser.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { cpSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spiderPlan, type SpiderPlan } from "../../images/shared/parity-spider.mjs";
import { CrossplaneRunner, type CrossplaneOptions } from "../agents/crossplane.ts";
import { executeTurn, type AgentExecution } from "../agents/execution.ts";
import type { Playbook } from "../playbook/schema.ts";

/** Describes scenario Verdict. */
export interface ScenarioVerdict { passed: boolean; failures: string[]; score?: number; nativeScore?: number }
/** The validator block's verdict: the only pass/fail authority. */
export interface Verdict { passed: boolean; perScenario: Record<string, ScenarioVerdict>; compositeScore: number | null; failures: string[] }
/** Advisory controller feedback; it never affects a verdict. */
export interface Feedback { issue: string; evidence: { screenshot?: string; observed?: Record<string, unknown> }; suggestion: string }

/** Describes validate Input. */
export interface ValidateInput { label: string; buildDir: string; salvagedDir: string; references?: string; validate: Playbook["validate"]; scenarioIds: string[]; outDir: string }
/** Describes control Input. */
export interface ControlInput extends ValidateInput { control: NonNullable<Playbook["validate"]["control"]> }
/** Describes browser Blocks. */
export interface BrowserBlocks {
  spiderBaseline?(plan: SpiderPlan, outDir: string): Promise<void>;
  validate(input: ValidateInput): Promise<Verdict>;
  control(input: ControlInput): Promise<Feedback[]>;
  contactSheet(input: { label: string; htmlFile: string; salvagedDir: string; outFile: string }): Promise<void>;
}

function copyOutputs(from: string, to: string, extension: string) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) if (name.endsWith(extension)) cpSync(path.join(from, name), path.join(to, name));
}

/** Browser blocks run as Crossplane AgentRuns (validator-browser, controller-browser); the engine only reads their outputs. */
export class CrossplaneBlocks implements BrowserBlocks {
  constructor(options: CrossplaneOptions, private readonly runner: AgentExecution = new CrossplaneRunner(options)) {}

  async spiderBaseline(input: SpiderPlan, outDir: string) {
    const plan = spiderPlan(input);
    const { outputDir, result } = await executeTurn(this.runner, {
      label: "spider-baseline", runtime: "controller-browser", controllerMode: "scripted",
      prompt: "Record a read-only baseline", budget: 1, task: { kind: "spider-baseline", plan }, timeoutSeconds: 300,
    });
    if (result.status !== "completed") throw new Error("Baseline browser evidence is unavailable.");
    mkdirSync(outDir, { recursive: true });
    for (const name of ["baseline.har", "baseline-structure.json"])
      cpSync(path.join(outputDir, name), path.join(outDir, name));
  }

  async validate(input: ValidateInput): Promise<Verdict> {
    const { outputDir, result } = await executeTurn(this.runner, { label: input.label, runtime: "validator-browser", prompt: "validate", budget: 1,
      task: { kind: "validate", validate: input.validate, scenarioIds: input.scenarioIds },
      copies: { build: input.buildDir, salvaged: input.salvagedDir, ...(input.references ? { references: input.references } : {}) }, timeoutSeconds: 600 });
    copyOutputs(outputDir, input.outDir, ".png");
    const verdict = result as unknown as Verdict;
    return { passed: Boolean(verdict.passed), perScenario: verdict.perScenario ?? {}, compositeScore: verdict.compositeScore ?? null, failures: verdict.failures ?? [] };
  }

  async control(input: ControlInput): Promise<Feedback[]> {
    const { outputDir } = await executeTurn(this.runner, { label: input.label, runtime: "controller-browser", controllerMode: input.control.mode, prompt: "control", budget: input.control.budget,
      task: { kind: "control", validate: input.validate, scenarioIds: input.scenarioIds, control: input.control, modelSlot: this.runner.options.models?.validation },
      copies: { build: input.buildDir, salvaged: input.salvagedDir, ...(input.references ? { references: input.references } : {}) }, timeoutSeconds: 900 });
    copyOutputs(outputDir, input.outDir, ".png");
    const file = path.join(outputDir, "feedback.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Feedback[] : [];
  }

  async contactSheet(input: { label: string; htmlFile: string; salvagedDir: string; outFile: string }) {
    const staging = path.join(path.dirname(input.htmlFile), "_sheet");
    mkdirSync(staging, { recursive: true });
    cpSync(input.htmlFile, path.join(staging, "contact-sheet.html"));
    cpSync(input.salvagedDir, path.join(staging, "salvaged"), { recursive: true });
    const { outputDir } = await executeTurn(this.runner, { label: input.label, runtime: "validator-browser", prompt: "contact sheet", budget: 1, task: { kind: "contact-sheet" }, copies: { sheet: staging }, timeoutSeconds: 300 });
    cpSync(path.join(outputDir, "contact-sheet.png"), input.outFile);
    writeFileSync(path.join(path.dirname(input.outFile), "contact-sheet.verdict"), "ok");
  }
}
