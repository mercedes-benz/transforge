// Implements crossplane.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Agent, AgentResult, AgentTurn, TurnLimits } from "./agent.ts";
import { withStructuredSkills, type ReceiptAsset } from "./assets.ts";
import { publishAssets, removeMountedPrompt, type AssetProjection } from "./mount-assets.ts";
import { collectWorkspace, stageWorkspace } from "./workspace-transfer.ts";

const run = promisify(execFile);
/** Defines kube Context. */
export const kubeContext = "kind-tf4";
/** Defines agent Run Api. */
export const agentRunApi = "tf4.transforge.io/v1alpha1";
/** Defines agent Namespace. */
export const agentNamespace = () => process.env.TF4_AGENT_NAMESPACE ?? "tf4";
const ephemeral = () => process.env.TF4_AGENT_WORKSPACE === "ephemeral";
/** Uses the in-cluster kubeconfig for AKS and the explicit kind context otherwise. */
export const kubectlContext = () => ephemeral() ? [] : ["--context", kubeContext];

/** Resolves the explicitly configured AKS image without falling back to a local image. */
export function aksAgentImage(image: string, env = process.env) {
  const local = /^tf4\/agent-([a-z0-9-]+):\d+\.\d+\.\d+$/.exec(image);
  const configured = local ? env[`TF4_AKS_IMAGE_${local[1]!.replaceAll("-", "_").toUpperCase()}`] : image;
  if (!configured || !/^[a-z0-9]{5,50}\.azurecr\.io\/transforge4\/agent-[a-z0-9-]+@sha256:[a-f0-9]{64}$/.test(configured)) return;
  return configured;
}
const agentUid = 10001;

/** Describes crossplane Options. */
export interface CrossplaneOptions {
  /** Absolute path of the host `runs/` directory that kind mounts at /tf4-runs. */
  runsRoot: string;
  /** Directory of the current run, inside runsRoot; turn directories are created under it. */
  runDir: string;
  runtime: string;
  images: Record<string, string>;
  wavePatchImage?: string;
  assets?: ReceiptAsset[];
  models?: { validation?: "primary" | "secondary"; summary?: "primary" | "secondary" };
  modelOverrides?: { primary: string; secondary: string };
  namespace?: string;
  secretName?: string;
  timeoutSeconds?: number;
  pollMs?: number;
  /** Test hook for the fake runtime: JS source (default export) written to input/fake-script.mjs. */
  fakeScript?: string;
}

/** The agent container runs as a fixed non-root uid, so the host-owned workspace must be writable by it. */
function openForContainer(directory: string) {
  if (statSync(directory).uid !== agentUid) chmodSync(directory, 0o777);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) openForContainer(full);
    else if (statSync(full).uid !== agentUid) chmodSync(full, 0o666);
  }
}

/** Defines kubectl. */
export const kubectl = async (args: string[], input?: string) => {
  const patchFile = args.indexOf("--patch-file=/dev/stdin");
  if (patchFile >= 0 && input !== undefined) {
    const directory = await mkdtemp(path.join(tmpdir(), "tf4-patch-"));
    try {
      const file = path.join(directory, "patch.json");
      await writeFile(file, input, { mode: 0o600 });
      return (await run("kubectl", [...kubectlContext(), ...args.toSpliced(patchFile, 1, "--patch-file", file)],
        { maxBuffer: 16_000_000 })).stdout;
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  const child = run("kubectl", [...kubectlContext(), ...args], { maxBuffer: 16_000_000 });
  if (input !== undefined) child.child.stdin?.end(input);
  return (await child).stdout;
};

/** The engine only ever creates an AgentRun; Crossplane renders the Job, so no process or Job is started here. */
export function agentRunManifest(options: { name: string; namespace: string; runtime: string; image: string; runDir: string; timeoutSeconds: number; rawTokenBudget: number; secretName?: string; controllerMode?: "scripted" | "stagehand"; vnc?: boolean; env: Record<string, string>; assets?: AssetProjection }) {
  const stagehand = options.runtime === "controller-browser" && options.controllerMode === "stagehand";
  const vnc = options.vnc && (stagehand || options.runtime === "legacy-browser");
  const localVnc = "tf4/agent-vnc:0.1.0";
  const pinned = ephemeral() && !!process.env.TF4_AGENT_COMPOSITION;
  const image = pinned ? aksAgentImage(options.image) : options.image;
  const vncImage = vnc ? (pinned ? aksAgentImage(localVnc) : localVnc) : undefined;
  if (!image || (vnc && !vncImage)) throw new Error("An AKS AgentRun requires pinned agent and display images.");
  const credentials = ["embedding", "signin-vision"].includes(options.runtime) ? { secretName: "tf4-llm" }
    : options.runtime === "claude-code" ? { secretName: "tf4-claude" }
    : options.runtime === "codex" || stagehand ? { secretName: options.secretName ?? "tf4-llm" } : {};
  return { apiVersion: agentRunApi, kind: "AgentRun", metadata: { name: options.name, namespace: options.namespace },
    spec: { runtime: options.runtime, image, runDir: options.runDir, timeoutSeconds: options.timeoutSeconds, rawTokenBudget: options.rawTokenBudget,
    ...(ephemeral() && { crossplane: { compositionRef: { name: process.env.TF4_AGENT_COMPOSITION ?? "agentrun-aks-workspace" } } }),
    ...credentials, ...(stagehand ? { stagehandTargetImage: image,
      ...(options.vnc ? { stagehandVncTargetImage: image } : {}) } : {}),
    ...(vncImage ? { vncImage } : {}),
      ...(options.assets ? { assetConfigMap: options.assets.name, assetItems: options.assets.items, assetOptional: false } : {}), env: options.env } };
}

/** Refuses to continue unless the kind-tf4 context and the AgentRun API are ready. */
export async function preflightCrossplane() {
  try {
    if (ephemeral()) {
      await kubectl(["get", "agentruns.tf4.transforge.io", "-n", agentNamespace(), "-o", "name", "--request-timeout=10s"]);
      return;
    }
    await run("kubectl", ["config", "get-contexts", kubeContext]);
    await kubectl(["wait", "xrd/agentruns.tf4.transforge.io", "xrd/agentassets.tf4.transforge.io", "--for=condition=Established", "--timeout=10s"]);
    await kubectl(["wait", "function.pkg.crossplane.io/function-patch-and-transform", "--for=condition=Healthy", "--timeout=10s"]);
  } catch (error) {
    throw new Error(`The Crossplane agent runtime is not ready: ${error instanceof Error ? error.message.split("\n")[0] : error}. Run infra/kind/up.sh and infra/kind/secret.sh first.`, { cause: error });
  }
}

/** Describes turn Spec. */
export interface TurnSpec {
  label: string; runtime: string; task: Record<string, unknown>; prompt: string; budget: number; uncachedBudget?: number;
  controllerMode?: "scripted" | "stagehand";
  vnc?: boolean;
  /** Existing directory mounted as the writable /work/workspace; blocks without one get an empty directory. */
  workspace?: string;
  /** Directories copied into /work/input/<name> (read-only in the container). */
  copies?: Record<string, string>;
  env?: Record<string, string>;
  timeoutSeconds?: number;
}
/** Describes turn Outcome. */
export interface TurnOutcome { turnDir: string; outputDir: string; result: { status: string; summary: string; [key: string]: unknown }; usage: { input: number; cached: number; output: number } }

/** Creates AgentRuns and waits for Crossplane's Job to finish; used for agents and for the browser blocks. */
/** Turn numbers are shared by every runner of a run directory, so agent and browser blocks never reuse an AgentRun name. */
function nextTurnNumber(agentDir: string, last: number) {
  const used = existsSync(agentDir) ? readdirSync(agentDir).map(entry => Number(/^(\d+)-/.exec(entry)?.[1] ?? 0)) : [];
  return Math.max(last, ...used) + 1;
}

/** Returns agent Run Name. */
export function agentRunName(runId: string, turn: string) {
  const safe = `tf4-${runId}-${turn}`.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-");
  if (safe.length <= 40) return safe;
  const hash = createHash("sha256").update(runId).digest("hex").slice(0, 10);
  return `${safe.slice(0, 28 - turn.length).replace(/-+$/, "")}-${hash}-${turn}`;
}

/** Implements the crossplane Runner. */
export class CrossplaneRunner {
  private turn = 0;
  constructor(readonly options: CrossplaneOptions, private readonly control = kubectl) {}

  async execute(spec: TurnSpec): Promise<TurnOutcome> {
    const { runsRoot, runDir } = this.options;
    const patchImage = spec.runtime === "codex" && /^enterprise-wave-\d+-patch-\d+(?:-(?:compile-only|file-scoped))?$/.test(spec.label) ?
      this.options.wavePatchImage : undefined;
    if (patchImage && !/^[a-z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(patchImage))
      throw new Error("The wave patch runtime requires a digest-pinned image.");
    const image = patchImage ?? this.options.images[spec.runtime];
    if (!image) throw new Error(`No image is configured for agent runtime ${spec.runtime}.`);
    const number = String(nextTurnNumber(path.join(runDir, "agent"), this.turn)).padStart(3, "0");
    this.turn = Number(number);
    const turnDir = path.join(runDir, "agent", `${number}-${spec.label.replace(/[^a-z0-9-]/gi, "_")}`);
    rmSync(turnDir, { recursive: true, force: true });
    for (const sub of ["input", "output"]) mkdirSync(path.join(turnDir, sub), { recursive: true });
    if (ephemeral()) {
      if (spec.workspace) await stageWorkspace(spec.workspace, turnDir);
    } else {
      if (spec.workspace) { symlinkSync(path.relative(turnDir, spec.workspace), path.join(turnDir, "workspace")); openForContainer(spec.workspace); }
      else mkdirSync(path.join(turnDir, "workspace"), { recursive: true });
      chmodSync(path.join(turnDir, "output"), 0o777);
      if (!spec.workspace) chmodSync(path.join(turnDir, "workspace"), 0o777);
    }
    const timeoutSeconds = spec.timeoutSeconds ?? this.options.timeoutSeconds ?? 3600;
    writeFileSync(path.join(turnDir, "input/task.json"), JSON.stringify({ label: spec.label, prompt: "prompt.md",
      budgets: { perTurnRawTokens: spec.budget, perTurnUncachedTokens: spec.uncachedBudget }, ...spec.task }, null, 2));
    const prompt = spec.runtime === "codex" ? withStructuredSkills(spec.prompt, this.options.assets) : spec.prompt;
    writeFileSync(path.join(turnDir, "input/prompt.md"), prompt);
    writeFileSync(path.join(turnDir, "input/env.json"), JSON.stringify(spec.env ?? {}));
    if (this.options.fakeScript) writeFileSync(path.join(turnDir, "input/fake-script.mjs"), this.options.fakeScript);
    for (const [name, source] of Object.entries(spec.copies ?? {})) cpSync(source, path.join(turnDir, "input", name), { recursive: true, filter: file =>
      !/(^|\/)(\.git|node_modules)$/.test(file) && (name !== "build" || !/(^|\/)salvaged$/.test(file)) });
    const name = agentRunName(path.basename(runDir), number);
    const namespace = this.options.namespace ?? agentNamespace();
    const assets = this.options.assets ? await publishAssets(this.control, runDir, name, namespace, this.options.assets, prompt) : undefined;
    const manifest = agentRunManifest({ name, namespace, runtime: spec.runtime, image, runDir: path.relative(runsRoot, turnDir), timeoutSeconds,
      rawTokenBudget: Math.max(1, spec.budget), secretName: this.options.secretName, controllerMode: spec.controllerMode, vnc: spec.vnc, env: {}, assets });
    await this.control(["apply", "-f", "-"], JSON.stringify(manifest));
    const deadline = Date.now() + (timeoutSeconds + 120) * 1000;
    let phase: string;
    for (;;) {
      const status = JSON.parse(await this.control(["get", "agentrun", name, "-n", namespace, "-o", "json"])) as { status?: { phase?: string } };
      phase = status.status?.phase ?? "";
      writeFileSync(path.join(turnDir, "agentrun.json"), JSON.stringify(status, null, 2));
      if (phase === "Succeeded" || phase === "Failed") break;
      if (Date.now() > deadline) { await this.control(["delete", "agentrun", name, "-n", namespace, "--ignore-not-found"]); throw new Error(`Turn ${spec.label} timed out after ${timeoutSeconds} s.`); }
      await new Promise(resolve => setTimeout(resolve, this.options.pollMs ?? 2000));
    }
    const resultFile = path.join(turnDir, "output/result.json"), receiptFile = path.join(turnDir, "output/receipt.json");
    if (!existsSync(receiptFile) || !existsSync(resultFile)) throw new Error(`Turn ${spec.label} ended ${phase} without result.json and receipt.json (see ${turnDir}).`);
    if (ephemeral() && spec.workspace) await collectWorkspace(spec.workspace, turnDir);
    const outcome: TurnOutcome = { turnDir, outputDir: path.join(turnDir, "output"), result: JSON.parse(readFileSync(resultFile, "utf8")),
      usage: (JSON.parse(readFileSync(receiptFile, "utf8")) as { usage: TurnOutcome["usage"] }).usage };
    await this.control(["delete", "agentrun", name, "-n", namespace, "--ignore-not-found", "--wait=false"]);
    if (assets) await removeMountedPrompt(this.control, assets, namespace);
    return outcome;
  }
}

/** Implements the crossplane Agent. */
export class CrossplaneAgent implements Agent {
  private readonly runner: CrossplaneRunner;
  constructor(options: CrossplaneOptions) { this.runner = new CrossplaneRunner(options); }

  async run(turn: AgentTurn, limits: TurnLimits): Promise<AgentResult> {
    const budget = limits.perTurnRawTokens;
    const { result, usage } = await this.runner.execute({ label: turn.label, runtime: this.runner.options.runtime,
      task: { kind: turn.label.split("-")[0], modelSlot: turn.modelSlot ?? (turn.role ? this.runner.options.models?.[turn.role] : undefined),
        models: this.runner.options.modelOverrides },
      prompt: turn.prompt, budget, uncachedBudget: limits.perTurnUncachedTokens, workspace: turn.cwd, copies: turn.inputs });
    const rawTokens = usage.input + usage.output;
    const cachedInputTokens = Math.min(usage.input, Math.max(0, usage.cached ?? 0));
    const stoppedForBudget = result.status === "budget-exceeded" || (budget > 0 && rawTokens > budget) ||
      (limits.perTurnUncachedTokens !== undefined && rawTokens - cachedInputTokens > limits.perTurnUncachedTokens);
    if (result.status === "failed" && !stoppedForBudget) throw new Error(`Agent turn ${turn.label} failed: ${result.summary}`);
    return { lastMessage: result.summary, usage: { inputTokens: usage.input, outputTokens: usage.output, rawTokens, cachedInputTokens },
      ...(stoppedForBudget ? { stoppedForBudget } : {}),
      ...(result.status === "step-limit-exceeded" && { stoppedForStepLimit: true }) };
  }
}
