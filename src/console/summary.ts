// Implements summary.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { devLocalReceipt } from "../engine/dev-local-receipt.ts";
import { workerPreflightStep } from "../engine/run-setup.ts";
import type { artifacts } from "./artifacts.ts";
import type { ConsoleMetadata } from "./metadata.ts";
import type { jobMetrics } from "./metrics.ts";
import type { timeline } from "./runtime.ts";
import type { LegacySignInEvidence } from "./legacy-session.ts";

type Workflow = Awaited<ReturnType<typeof timeline>>;
type Evidence = Awaited<ReturnType<typeof artifacts>>;
type RunStatus = Evidence["status"];
type Definition = ConsoleMetadata["steps"][number];
type Engine = ConsoleMetadata["parityEngines"][number];
type Metrics = ReturnType<typeof jobMetrics>;
const limit = 15_000;
const waiting = "waiting-for-assets-approval";
const failureState = (state?: string) => Boolean(state && /^(ERROR|CANCELLED|MAX_RECOVERY_ATTEMPTS_EXCEEDED|blocked|failed)$|-failed$/.test(state));
const matchesOperation = (operation: string, name: string) =>
  name.endsWith(":") || name.endsWith("-") ? operation.startsWith(name) : operation === name || operation.startsWith(`${name}-`);
function substeps(names: readonly string[], workflow: Workflow, reusedStage = false) {
  return names.map(id => {
    const recorded = workflow?.steps.findLast(step => matchesOperation(step.name, id));
    if (!recorded && reusedStage) return { id, status: "passed", reused: true };
    return { id, status: !recorded ? "pending" : recorded.failed ? "failed" : recorded.finished ? "passed" : "running",
      ...(recorded && (id === "enterprise:restore-live-recovery" || id === "enterprise:live-recovery-review") && { reused: true }) };
  });
}
const twinFlow = [
  { id: "analyse", title: "Analyse", operations: ["twin:prepare"], panels: ["timeline"] },
  { id: "salvage", title: "Salvage", operations: ["twin:salvage-schema"], panels: ["timeline"] },
  { id: "analyse-domains", title: "Analyse again", operations: ["twin:analyse-domains"], panels: ["timeline"] },
  { id: "architecture", title: "Architecture", operations: ["twin:architecture-baseline"], panels: [] },
  { id: "generated-tasks", title: "Generated tasks", operations: ["twin:generated-tasks", "twin:contract-freeze"], panels: [] },
  { id: "implement", title: "Implement all tasks", operations: ["twin:generate-", "twin:record-candidate"], panels: ["turns"] },
  { id: "parity", title: "Deploy and test parity", operations: ["twin:compile", "twin:contract", "twin:fixture-preflight",
    "twin:validate", "twin:promot", "twin:legacy-unavailable"], panels: ["compiler", "contract", "api", "roles", "rows", "browser", "images", "promotion"] },
] as const;

function twinFlowProgress(workflow: Workflow, data: Evidence) {
  const transitions = workflow?.twinState?.transitions;
  const active = transitions?.at(-1);
  if (transitions && active) return {
    currentStep: active.stage,
    steps: twinFlow.map(({ id, title, panels, operations }, index) => {
      const recorded = transitions.findLast(event => event.stage === id && (index < 4 || event.iteration === active.iteration));
      const status = id === active.stage && failureState(workflow.state) ? "failed" :
        recorded?.status === "running" && id !== active.stage ? "pending" : recorded?.status ?? "pending";
      return { id, title, panels: [...panels], status, substeps: substeps(operations, workflow) };
    }),
  };
  const operations = workflow?.steps ?? [];
  const matched = (operation: string) => twinFlow.findIndex(step => step.operations.some(prefix => operation.startsWith(prefix)));
  const latest = Math.max(0, matched(operations.findLast(operation => matched(operation.name) >= 0)?.name ?? ""));
  const cursor = ["planning-tasks", "waiting_twin_contract", "contract-approval-failed"].includes(data.status?.state ?? "") ? 4 : data.status?.state === "generating" ? 5 :
    data.status?.state === "compiling" ? 6 : latest;
  const terminal = workflow?.state === "SUCCESS" || failureState(workflow?.state);
  const failure = failureState(workflow?.state) || (terminal && failureState(data.status?.state));
  const last = data.twinPlanning?.iterations.at(-1)?.receipt;
  return {
    currentStep: twinFlow[cursor]?.id ?? null,
    steps: twinFlow.map(({ id, title, panels, operations }, index) => ({ id, title, panels: [...panels], substeps: substeps(operations, workflow),
      status: id === "salvage" && data.twinPlanning?.domains?.graph.salvaged === false ? "skipped" :
        index < cursor ? "passed" : index > cursor ? "pending" :
        last?.result === "candidate-only" || last?.result === "blocked" ? "blocked" :
          failure ? "failed" : data.status?.state === "waiting_twin_contract" ? "waiting_approval" : terminal ? "passed" : "running" })),
  };
}

/** Returns state Version. */
export function stateVersion(id: string, workflow: Workflow, status: RunStatus) {
  return createHash("sha256").update(JSON.stringify([id, workflow?.state, workflow?.steps.length,
    workflow?.steps.at(-1), status?.state, status?.at, workflow?.twinState?.transitions.at(-1)?.sequence])).digest("hex");
}

/** Returns approve Versioned Run. */
export async function approveVersionedRun(id: string, version: string | undefined, workflow: Workflow, status: RunStatus,
  send: (version: string) => Promise<void>) {
  if (workflow?.state !== "PENDING" || status?.state !== waiting || version !== stateVersion(id, workflow, status))
    return { status: 409, body: { error: "The run changed or is no longer awaiting asset approval. Refresh and review the current step." } };
  await send(version);
  return { status: 202, body: { approved: true } };
}

/** Returns step Progress. */
export function stepProgress(definitions: Definition[], workflow: Workflow, status: RunStatus) {
  const currentState = status?.state === "waiting_legacy_contract" && !definitions.some(step => step.states.includes("waiting_legacy_contract"))
    ? "converting-enterprise-draft" : status?.state ?? "";
  const failure = failureState(workflow?.state) || failureState(status?.state);
  const completed = !failure && (status?.state === "completed" || (!status && workflow?.state === "SUCCESS"));
  const matches = definitions.map(step =>
    step.states.includes(currentState) || workflow?.steps.some(operation =>
      step.operations.some(name => matchesOperation(operation.name, name))));
  const current = definitions.findIndex(step => step.states.includes(currentState));
  const lastMatch = Math.max(0, matches.findLastIndex(Boolean));
  const cursor = current >= 0 ? (currentState === "converting-enterprise-draft" && lastMatch > current ? lastMatch : current) : lastMatch;
  const active = Boolean(status || workflow?.steps.length || workflow?.state === "PENDING");
  const recorded = (name: string) => workflow?.steps.some(step => step.name === name && step.finished && !step.failed);
  const sourceOnly = recorded("source-only:record") && !recorded("deferred-parity:bind");
  const recovered = Boolean(workflow?.parentRun || recorded("enterprise:restore-live-recovery") || recorded("enterprise:live-recovery-review"));
  const steps = definitions.map(({ id, title, panels, approval, operations }, index) => {
    const stepStatus = sourceOnly && (["auth", "validate"].includes(id) || (id === "replay" && currentState !== "waiting_operator_decisions")) ? "skipped" :
      completed || (index < cursor && (status?.state !== "completed-partial" || matches[index])) ? "passed" :
      index > cursor || !active ? "pending" :
      failure ? "failed" :
      (approval && status?.state === waiting) || (current === index && status?.state.startsWith("waiting_")) ? "waiting_approval" :
      status?.state === "completed-partial" && !matches[index] ? "pending" :
      workflow?.state === "SUCCESS" ? "passed" : "running";
    const directRun = workflow?.steps.some(op => operations.some(name => matchesOperation(op.name, name) &&
      !name.startsWith("enterprise:restore-") && !name.startsWith("enterprise:live-recovery-")));
    const reused = recovered && stepStatus === "passed" && index < cursor && !directRun;
    return { id, title, panels, substeps: substeps(operations, workflow, reused || (recovered && stepStatus === "passed")),
      status: stepStatus, ...(reused && { reused: true }) };
  });
  return { steps, currentStep: (completed ? steps.at(-1) : steps[cursor])?.id ?? null };
}

const checks = (data: Evidence | undefined) => data?.parity?.rounds.at(-1) ?? [];
const successCount = (values: { passed: boolean }[]) => ({ passed: values.filter(value => value.passed).length, total: values.length });
const report = (counts: { passed: number; total: number }) => counts.total ? `${counts.passed}/${counts.total} passed` : null;
const trimmed = (value: string) => value.slice(0, 120);
const compactText = (value: string, bytes: number) => {
  let end = value.length;
  while (Buffer.byteLength(JSON.stringify(value.slice(0, end))) > bytes) end--;
  return value.slice(0, end);
};

function engineEvidence(engine: Engine, id: string, data: Evidence, external?: Evidence) {
  const { evidence, evidenceRun } = engine;
  if (evidence === "decoder") {
    const colour = data.colour ?? external?.colour;
    const runs = data.checks.flatMap(turn => Object.entries(turn.perScenario));
    const relevant = new Map(runs.filter(([name]) => engine.scenarios?.includes(name)));
    return { result: colour ? `Decoder: ${(colour.mismatch * 100).toFixed(2)}% pixel mismatch (${colour.passed ? "pass" : "fail"})` : null,
      notes: [...relevant].slice(0, 6).map(([name, result]) => `${trimmed(name)}: ${result.passed ? "passed" : "failed"} (browser)`),
      sourceRun: data.colour ? id : external?.colour ? evidenceRun : undefined };
  }
  if (evidence === "contact") {
    const file = data.images.includes("contact-sheet.png") ? "contact-sheet.png" : undefined;
    return { result: file ? "Contact sheet recorded" : null, image: file, sourceRun: file ? id : undefined };
  }
  if (evidence === "coverage") {
    const coverage = data.coverage ?? external?.coverage;
    const entries = Object.entries(coverage ?? {});
    const total = entries.reduce((sum, [, count]) => ({ passed: sum.passed + count.passed, total: sum.total + count.total }), { passed: 0, total: 0 });
    return { result: report(total), sourceRun: data.coverage ? id : external?.coverage ? evidenceRun : undefined,
      notes: entries.slice(0, 12).map(([name, count]) => `${trimmed(name)}: ${count.passed}/${count.total}`) };
  }
  const last = checks(data);
  if (evidence === "rows") {
    const rows = last.filter(check => check.legacy || check.target);
    const count = (side?: typeof rows[number]["legacy"]) => side ? `+${side.added} / ~${side.changed} / −${side.removed}` : "—";
    return { result: report(successCount(rows)), notes: rows.slice(0, 6).map(row =>
      `${trimmed(row.id)}: legacy ${count(row.legacy)}, twin ${count(row.target)}`) };
  }
  if (evidence === "roles") return { result: report(successCount(data.authorization?.matrix ?? [])) };
  if (evidence === "browser") return { result: data.parity?.status === "blocked" ?
    `Target browser: ${report(successCount(data.browser?.results.target ?? [])) ?? "not run"}; legacy browser blocked` :
    report(successCount(Object.values(data.browser?.results ?? {}).flat())),
    image: data.twins[0]?.target, sourceRun: data.twins.length ? id : undefined };
  const api = last.filter(check => check.legacyStatus !== undefined || check.targetStatus !== undefined ||
    check.id.includes(engine.id));
  return { result: report(successCount(api)), notes: api.slice(0, 6).map(check =>
    `${trimmed(check.id)}: ${check.legacyStatus ?? "—"} → ${check.targetStatus ?? "—"}`) };
}

/** Run Summary. */
export async function runSummary({ id, workflow, data, metadata, counts, sample, loadEvidence, models, queueDepth = null }: {
  id: string; workflow: Workflow; data: Evidence; metadata?: ConsoleMetadata;
  counts: Awaited<ReturnType<Metrics["counts"]>>; sample: Awaited<ReturnType<Metrics["latest"]>>;
  loadEvidence: (id: string) => Promise<Evidence | undefined>;
  models: { primary: string; secondary: string };
  queueDepth?: number | null;
}) {
  const external = new Map<string, Promise<Evidence | undefined>>();
  const parityEngines = await Promise.all((metadata?.parityEngines ?? []).map(async engine => {
    const { id: engineId, title, reference, step, evidenceRun } = engine;
    if (evidenceRun && evidenceRun !== id && !external.has(evidenceRun)) external.set(evidenceRun, loadEvidence(evidenceRun));
    return { id: engineId, title, reference, step, ...engineEvidence(engine, id, data, evidenceRun ? await external.get(evidenceRun) : undefined) };
  }));
  const business = checks(data).filter(check => check.ssim !== undefined || check.id.includes("/"));
  if (business.length) parityEngines.push({ id: "business-screen-parity", title: "Business screen parity",
    reference: "Authenticated legacy browser · identical inputs · SSIM ≥ 98%", step: "validate",
    result: report(successCount(business)), notes: business.map(check => check.ssim === undefined
      ? `${trimmed(check.id)}: missing evidence`
      : `${trimmed(check.id)}: SSIM ${(check.ssim * 100).toFixed(2)}%, DOM ${((check.dom ?? 0) * 100).toFixed(2)}%, text and inputs ${check.io ? "match" : "differ"}`),
  });
  const tokenCounts = new Map<string, number>();
  for (const turn of data.turns) {
    if (!turn.usage || !(turn.model || turn.runtime === "codex")) continue;
    const model = turn.model === models.primary || turn.model === models.secondary ? turn.model : "other / unspecified";
    tokenCounts.set(model, (tokenCounts.get(model) ?? 0) + turn.usage.input + turn.usage.output);
  }
  const estimatedTakeoverTokens = data.estimatedTakeoverTokens;
  const used = Math.max(data.rawTokens, estimatedTakeoverTokens + [...tokenCounts.values()].reduce((sum, count) => sum + count, 0));
  const kindLocal = data.status?.cluster === devLocalReceipt.cluster ||
    workflow?.workflowName === "tf4.run" || workflow?.workflowName === "tf4.twin-generate";
  const preflightFailed = workflow?.steps.some(step => step.name === workerPreflightStep && step.failed);
  const projected = workflow?.twinState?.transitions.at(-1);
  const displayState = projected?.outcome === "promoted" ? "completed" : projected?.outcome ??
    (projected && (projected.status === "waiting_approval" ? "waiting_twin_contract" :
      projected.gate ? `${projected.gate}-${projected.status}` : projected.stage));
  return {
    id, workflow: workflow?.workflowName ?? metadata?.workflow ?? null, parentRun: workflow?.parentRun,
    targetStack: workflow?.targetStack,
    ...(kindLocal ? devLocalReceipt : {}),
    runStatus: compactText((failureState(workflow?.state) ? workflow?.state : displayState ?? data.status?.state ?? workflow?.state) ?? "recorded evidence", 120),
    ...(preflightFailed && { failureMessage: "Crossplane preflight failed on the AKS worker. Check worker access to the AgentRun API before retrying." }),
    stateVersion: stateVersion(id, workflow, data.status),
    ...(projected && { transitionVersion: projected.sequence, iteration: projected.iteration,
      gate: projected.gate, outcome: projected.outcome }),
    ...(projected || data.twinPlanning || data.status?.state === "waiting_twin_contract" ? twinFlowProgress(workflow, data) : stepProgress(metadata?.steps ?? [], workflow, data.status)),
    parityEngines, previews: metadata?.previews ?? [],
    nfrContractAvailable: "nfrContractAvailable" in data && data.nfrContractAvailable,
    generationPlanRevision: data.generationPlanRevision,
    dispatchRevision: data.dispatchRevision,
    progress: { ...("progress" in data ? data.progress : undefined), started: workflow?.started, finished: workflow?.finished,
      updated: data.status?.at, stopped: workflow?.state === "SUSPENDED" || workflow?.state === "CANCELLED" || data.budgetStopped,
      failed: failureState(workflow?.state) || (projected ? projected.outcome === "failed" || projected.outcome === "interrupted"
        : failureState(data.status?.state)), parity: data.parity ? successCount(checks(data)) : undefined },
    telemetry: { ...counts, sample, queueDepth, tokens: { used, ...(estimatedTakeoverTokens && { estimatedTakeoverTokens }),
      candidateRun: workflow?.candidateRun,
      budget: data.generationBudget?.perRunRawTokens ?? workflow?.budget ?? metadata?.archivedRuns.find(run => run.id === id)?.budget ?? null,
      models, byModel: Object.fromEntries(tokenCounts) } },
  };
}

/** Serialize Summary. */
export function serializeSummary(summary: Awaited<ReturnType<typeof runSummary>> & {
  playbookId?: string; availableActions?: readonly string[]; vncAvailable?: boolean; vncRecovering?: boolean;
  legacySignIn?: LegacySignInEvidence;
  workspaceTakeoverAvailable?: boolean;
  workspaceTakeoverWarning?: { warning: string; reason?: string; approvalRequestId?: string };
  workspaceTakeoverDenial?: string;
  workspaceEditor?: { requestId: string; state: string };
  waiting?: { position: number; active: number | null; reason: string };
}) {
  const payload = JSON.stringify(summary);
  if (Buffer.byteLength(payload) <= limit) return payload;
  const compact = { ...summary, parityEngines: summary.parityEngines.map(engine => ({ ...engine, notes: undefined })) };
  const withoutNotes = JSON.stringify(compact);
  if (Buffer.byteLength(withoutNotes) <= limit) return withoutNotes;
  return JSON.stringify({ ...compact,
    steps: compact.steps.map(step => ({ ...step, title: compactText(step.title, 180) })),
    parityEngines: compact.parityEngines.map(engine => ({ ...engine, title: compactText(engine.title, 180),
      reference: compactText(engine.reference, 360), image: undefined })),
    previews: compact.previews.map(preview => ({ ...preview, title: compactText(preview.title, 180) })),
  });
}
