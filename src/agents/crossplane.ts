// Implements crossplane.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { withAgentAdmission } from "./cluster-admission.ts";
import { admitStandaloneAgentRun, currentAgentRunFence, registerAgentRun, whileAgentRunUnfenced } from "../esb/takeover-fence.ts";
import { conversionSecretName } from "../project/legacy-auth.ts";
import { AgentRunQuiescenceUnverified, InterruptedAgentTurn, type Agent, type AgentResult, type AgentTurn, type TurnLimits } from "./agent.ts";
import { withStructuredSkills, type ReceiptAsset } from "./assets.ts";
import { verifyAgentEgressDns } from "./egress-dns.ts";
import { executeTurn, type AgentExecution } from "./execution.ts";
import { publishAssets, removeMountedPrompt, type AssetProjection } from "./mount-assets.ts";
import { stopAgentRunPod } from "./takeover-pod.ts";
import { collectWorkspace, stageWorkspace } from "./workspace-transfer.ts";
import { WorkspaceTakeoverCredentialsDenied } from "./takeover-credentials.ts";
import { azureOpenAi } from "./azure-openai.ts";
import { checkTurn } from "./turn-policy.ts";
import { awaitAgentRunChange } from "./agentrun-wait.ts";
import { assertContextManifestRuntime, writeContextManifest } from "./context-manifest.ts";
import { openForContainer } from "./open-for-container.ts";
import { agentRunName, nextTurnNumber } from "./turn-name.ts";

export { agentRunName } from "./turn-name.ts";

const run = promisify(execFile);
const outputVisibilityGraceMs = 35_000;
/** Defines kube Context. */
export const kubeContext = "kind-tf4";
/** Defines agent Run Api. */
export const agentRunApi = "tf4.transforge.io/v1alpha1";
/** Defines agent Namespace. */
export const agentNamespace = () => process.env.TF4_AGENT_NAMESPACE ?? "tf4";
const ephemeral = () => process.env.TF4_AGENT_WORKSPACE === "ephemeral";
export const localAgentContext = (env = process.env) => z.enum([kubeContext, "kind-tf4-verify"]).parse(env.TF4_AGENT_KIND_CONTEXT ?? kubeContext);
/** Uses the in-cluster kubeconfig for AKS and the explicit kind context otherwise. */
export const kubectlContext = (env = process.env) => env.TF4_AGENT_WORKSPACE === "ephemeral" ? [] : ["--context", localAgentContext(env)];

/** Resolves the explicitly configured AKS image without falling back to a local image. */
export function aksAgentImage(image: string, env = process.env) {
  const local = /^tf4\/agent-([a-z0-9-]+):\d+\.\d+\.\d+$/.exec(image);
  const configured = local ? env[`TF4_AKS_IMAGE_${local[1]!.replaceAll("-", "_").toUpperCase()}`] : image;
  if (!configured || !/^[a-z0-9]{5,50}\.azurecr\.io\/transforge4\/agent-[a-z0-9-]+@sha256:[a-f0-9]{64}$/.test(configured)) return;
  return configured;
}
export const managedTakeoverAnnotation = "tf4.transforge.io/takeover-managed";
const appliedAgentRun = z.object({
  metadata: z.object({ name: z.string(), namespace: z.string(), uid: z.uuid() }),
});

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

/** Crossplane renders the Job from this AgentRun. */
export function agentRunManifest(options: { name: string; namespace: string; runtime: string; image: string; runDir: string; timeoutSeconds: number; rawTokenBudget: number; contextManifestSha256?: string; secretName?: string; formSecretName?: string; controllerMode?: "scripted" | "stagehand"; vnc?: boolean; env: Record<string, string>; assets?: AssetProjection }) {
  const tenant = options.namespace.startsWith("tf4-tenant-");
  if (tenant && !process.env.TF4_AGENT_COMPOSITION) throw new Error("A tenant worker requires its isolated composition.");
  const stagehand = options.runtime === "controller-browser" && options.controllerMode === "stagehand";
  const vnc = options.vnc && (stagehand || options.runtime === "legacy-browser");
  const localVnc = "tf4/agent-vnc:0.1.0";
  const pinned = ephemeral() && !!process.env.TF4_AGENT_COMPOSITION;
  const image = pinned ? aksAgentImage(options.image) : options.image;
  const vncImage = vnc ? (pinned ? aksAgentImage(localVnc) : localVnc) : undefined;
  if (!image || (vnc && !vncImage)) throw new Error("An AKS AgentRun requires pinned agent and display images.");
  const openAiRuntime = ["codex", "embedding", "signin-vision"].includes(options.runtime) || stagehand;
  const azure = azureOpenAi(options.runtime, undefined);
  const secretName = azure ? undefined : options.runtime === "claude-code" ? "tf4-claude" : openAiRuntime
    ? options.secretName ?? process.env.TF4_AGENT_MODEL_SECRET ?? "tf4-llm" : undefined;
  if (secretName !== undefined && (secretName.length > 253 ||
    !secretName.split(".").every(label => /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/.test(label))))
    throw new Error("AgentRun model Secret must be a Kubernetes DNS subdomain.");
  const skills = options.assets && ["codex", "fake"].includes(options.runtime) &&
    options.assets.skills.length > 0 ? { name: options.assets.name, items: options.assets.skills } : undefined;
  if (options.formSecretName !== undefined && (options.runtime !== "legacy-browser" || !conversionSecretName.test(options.formSecretName)))
    throw new Error("Invalid legacy browser Secret reference.");
  return { apiVersion: agentRunApi, kind: "AgentRun", metadata: { name: options.name, namespace: options.namespace },
    spec: { runtime: options.runtime, image, runDir: options.runDir, timeoutSeconds: options.timeoutSeconds, rawTokenBudget: options.rawTokenBudget,
    ...((ephemeral() || tenant) && { crossplane: {
      compositionRef: { name: process.env.TF4_AGENT_COMPOSITION ?? "agentrun-aks-workspace" } } }),
    ...(azure && { azureWorkloadIdentity: "true" }),
    ...(options.formSecretName && { formSecretName: options.formSecretName }), ...(options.runtime === "legacy-browser" && { liveOutput: "enabled" }),
    ...(options.contextManifestSha256 && { contextManifestSha256: options.contextManifestSha256 }),
    ...(secretName === undefined ? {} : { secretName }), ...(stagehand ? { stagehandTargetImage: image,
      ...(options.vnc ? { stagehandVncTargetImage: image } : {}) } : {}),
    ...(vncImage ? { vncImage } : {}),
      ...(options.assets ? { assetConfigMap: options.assets.name, assetItems: options.assets.items, assetOptional: false } : {}),
      ...(skills && { skillProjection: skills }), env: options.env } };
}

/** Refuses to continue unless the selected context and the AgentRun API are ready. */
export async function preflightCrossplane() {
  try {
    if (ephemeral()) {
      await kubectl(["get", "agentruns.tf4.transforge.io", "-n", agentNamespace(), "-o", "name", "--request-timeout=10s"]);
      return;
    }
    await run("kubectl", ["config", "get-contexts", localAgentContext()]);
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
  contextManifest?: boolean;
  env?: Record<string, string>;
  timeoutSeconds?: number;
}
/** Describes turn Outcome. */
export interface TurnOutcome { turnDir: string; outputDir: string; result: { status: string; summary: string; [key: string]: unknown }; usage: { input: number; cached: number; output: number } }

/** Creates AgentRuns and waits for Crossplane's Job to finish; used for agents and for the browser blocks. */

/** Implements the crossplane Runner. */
export class CrossplaneRunner implements AgentExecution {
  private turn = 0;
  constructor(readonly options: CrossplaneOptions, private readonly control = kubectl) {}
  supports(runtime: string) { return Object.hasOwn(this.options.images, runtime) && Boolean(this.options.images[runtime]); }

  execute(spec: TurnSpec): Promise<TurnOutcome> {
    return admitStandaloneAgentRun(path.basename(this.options.runDir), () => this.executeTurn(spec));
  }

  private async executeTurn(spec: TurnSpec): Promise<TurnOutcome> {
    const { runsRoot, runDir } = this.options;
    const azure = azureOpenAi(spec.runtime, spec.task.modelSlot);
    const prompt = spec.runtime === "codex" ? withStructuredSkills(spec.prompt, this.options.assets) : spec.prompt;
    if (spec.contextManifest) assertContextManifestRuntime(spec.runtime);
    const { limits, models } = await checkTurn(spec, prompt);
    const timeoutSeconds = Math.min(spec.timeoutSeconds ?? this.options.timeoutSeconds ?? 3600, limits.turnSeconds);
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
    writeFileSync(path.join(turnDir, "input/task.json"), JSON.stringify({ label: spec.label, prompt: "prompt.md",
      budgets: { perTurnRawTokens: spec.budget, perTurnUncachedTokens: spec.uncachedBudget }, ...spec.task,
      ...(spec.runtime === "codex" && { executionPolicy: { models, limits } }),
      ...(azure && { azureOpenAi: azure }) }, null, 2));
    writeFileSync(path.join(turnDir, "input/prompt.md"), prompt);
    writeFileSync(path.join(turnDir, "input/env.json"), JSON.stringify(spec.env ?? {}));
    if (this.options.fakeScript) writeFileSync(path.join(turnDir, "input/fake-script.mjs"), this.options.fakeScript);
    for (const [name, source] of Object.entries(spec.copies ?? {})) cpSync(source, path.join(turnDir, "input", name), { recursive: true, filter: file =>
      !/(^|\/)(\.git|node_modules)$/.test(file) && (name !== "build" || !/(^|\/)salvaged$/.test(file)) });
    const contextManifestSha256 = spec.contextManifest ? writeContextManifest(path.join(turnDir, "input")) : undefined;
    const isolated = ephemeral() && process.env.TF4_TWIN_GATE_EXECUTOR === "kubernetes";
    const name = agentRunName(`${isolated ? "twin-" : ""}${path.basename(runDir)}`, number);
    const namespace = this.options.namespace ?? agentNamespace();
    const egress = await verifyAgentEgressDns(process.env.TF4_AGENT_EGRESS_DNS);
    if (egress) writeFileSync(path.join(turnDir, "egress-dns.json"), JSON.stringify(egress, null, 2));
    const assets = this.options.assets ? await publishAssets(this.control, runDir, name, namespace, this.options.assets, prompt, isolated) : undefined;
    const manifest = agentRunManifest({ name, namespace, runtime: spec.runtime, image, runDir: path.relative(runsRoot, turnDir), timeoutSeconds,
      rawTokenBudget: Math.max(1, spec.budget), contextManifestSha256, secretName: this.options.secretName, controllerMode: spec.controllerMode, vnc: spec.vnc, env: {}, assets });
    const uid = await withAgentAdmission(namespace, name, this.control, () => registerAgentRun({ name, namespace }, async registered => {
      const args = ["apply", "-f", "-"];
      if (registered) args.push("-o", "json", "--request-timeout=15s");
      const manifestMetadata = registered ? { ...manifest.metadata, annotations: { [managedTakeoverAnnotation]: "true" } } : manifest.metadata;
      const response = await this.control(args, JSON.stringify({ ...manifest, metadata: manifestMetadata }));
      if (!registered) return "";
      const { metadata } = appliedAgentRun.parse(JSON.parse(response));
      if (metadata.name !== name || metadata.namespace !== namespace) throw new Error("Applied AgentRun identity changed.");
      return metadata.uid;
    }));
    const deadline = Date.now() + (timeoutSeconds + 120) * 1000;
    let firstTerminalAt: number | undefined;
    const outputDir = path.join(turnDir, "output");
    const resultFile = path.join(outputDir, "result.json"), receiptFile = path.join(outputDir, "receipt.json");
    for (;;) {
      const identity = { name, namespace, uid };
      const takeover = uid ? await currentAgentRunFence(identity) : undefined;
      if (takeover) {
        const proof = await stopAgentRunPod(identity, takeover.requestId, takeover.store, this.control)
          .catch(error => {
            if (error instanceof WorkspaceTakeoverCredentialsDenied) throw error;
            throw new AgentRunQuiescenceUnverified(error);
          });
        throw new InterruptedAgentTurn(takeover.requestId, turnDir, proof, spec.workspace);
      }
      const status = JSON.parse(await this.control(["get", "agentrun", name, "-n", namespace, "-o", "json"])) as { status?: { phase?: string } };
      const phase = status.status?.phase ?? "";
      writeFileSync(path.join(turnDir, "agentrun.json"), JSON.stringify(status, null, 2));
      const terminal = phase === "Succeeded" || phase === "Failed";
      const now = Date.now();
      if (terminal) firstTerminalAt ??= now;
      const awaitingOutput = terminal && ephemeral() && now - (firstTerminalAt ?? now) < outputVisibilityGraceMs &&
        (!existsSync(resultFile) || !existsSync(receiptFile) ||
          (spec.workspace && !existsSync(path.join(turnDir, "workspace.result.tar"))));
      if ((terminal && !awaitingOutput) || (!terminal && now > deadline)) {
        const finished = await whileAgentRunUnfenced(async () => {
          if (!terminal) {
            await this.control(["delete", "agentrun", name, "-n", namespace, "--ignore-not-found"]);
            throw new Error(`Turn ${spec.label} timed out after ${timeoutSeconds} s.`);
          }
          if (!existsSync(receiptFile) || !existsSync(resultFile)) throw new Error(`Turn ${spec.label} ended ${phase} without result.json and receipt.json (see ${turnDir}).`);
          const recorded = JSON.parse(readFileSync(receiptFile, "utf8")) as { model?: string; usage: TurnOutcome["usage"] };
          if (ephemeral() && spec.workspace) await collectWorkspace(spec.workspace, turnDir);
          const result: TurnOutcome = { turnDir, outputDir, result: JSON.parse(readFileSync(resultFile, "utf8")),
            usage: recorded.usage };
          await this.control(["delete", "agentrun", name, "-n", namespace, "--ignore-not-found", "--wait=false"]);
          if (assets) await removeMountedPrompt(this.control, assets, namespace);
          const slot = spec.task.modelSlot === "secondary" ? "secondary" : "primary";
          const expected = this.options.modelOverrides?.[slot];
          if (spec.runtime === "codex" && expected && recorded.model !== expected)
            throw new Error("Codex receipt does not match the selected model.");
          return result;
        });
        if (finished) return finished.result;
      }
      await awaitAgentRunChange({ name, namespace }, this.options.pollMs);
    }
  }
}

/** Implements the crossplane Agent. */
export class CrossplaneAgent implements Agent {
  constructor(options: CrossplaneOptions, private readonly runner: AgentExecution = new CrossplaneRunner(options)) {}

  async run(turn: AgentTurn, limits: TurnLimits): Promise<AgentResult> {
    const budget = limits.perTurnRawTokens;
    const { result, usage } = await executeTurn(this.runner, { label: turn.label, runtime: this.runner.options.runtime,
      task: { kind: turn.label.split("-")[0], modelSlot: turn.modelSlot ?? (turn.role ? this.runner.options.models?.[turn.role] : undefined),
        models: this.runner.options.modelOverrides },
      prompt: turn.prompt, budget, uncachedBudget: limits.perTurnUncachedTokens, workspace: turn.cwd, copies: turn.inputs, contextManifest: turn.contextManifest });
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
