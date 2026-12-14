// Implements artifacts.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { fileCategories } from "../../modules/legacy-inventory/file-coverage.ts";
import { takeoverBudgetEstimate } from "../agents/agent.ts";
import { readGenerationBudget } from "../engine/generation-budget.ts";
import { dispatchRevisionFile, dispatchRevisionSummary } from "../engine/legacy-dispatch-revision.ts";
import { revisionReceipt, revisionSummary } from "../engine/legacy-slice-revision.ts";
import { architectureFiles, architectureManifest } from "../engine/twin-architecture.ts";
import type { TwinState } from "../engine/twin-run-state.ts";
import { twinAnalysisFile, twinAnalysisSchema, twinIterationFile, twinIterationSchema,
  twinSourceAnalysisFile, twinTaskPlanFile, twinTaskPlanSchema } from "../engine/twin-task-plan.ts";
import { readRunProgress } from "./progress.ts";

/** Run Id. */
export const runId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/);
const segment = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,150}$/;
const count = z.strictObject({ passed: z.number(), total: z.number() });
const coverage = z.object({ coverage: z.record(z.string(), count) });
const inventoryCoverage = z.object({
  raw: z.record(z.string(), z.number().int().nonnegative()),
  provisional: z.record(z.string(), z.number().int().nonnegative()),
  planned: z.number().int().nonnegative(),
  unassigned: z.number().int().nonnegative(),
  unresolved: z.number().int().nonnegative(),
  blocking: z.array(z.string()).max(20),
});
const status = z.object({ state: z.string(), at: z.string(), failures: z.array(z.string()).optional(),
  commit: z.string().regex(/^[a-f0-9]{40}$/).optional().catch(undefined),
  decisionRound: z.number().int().nonnegative().optional(), contractDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  cluster: z.literal("kind-tf4").optional(), egressIsolation: z.literal("unenforced").optional() });
const verdict = z.object({ passed: z.boolean(), perScenario: z.record(z.string(), z.object({
  passed: z.boolean(), score: z.number().optional(), nativeScore: z.number().optional(),
})) });
const deltaCount = z.union([z.number().int().nonnegative(), z.array(z.unknown()).transform(rows => rows.length)]);
const delta = z.object({ added: deltaCount, removed: deltaCount, changed: deltaCount });
const twin = z.object({ status: z.string(), rounds: z.array(z.array(z.object({
  id: z.string(), passed: z.boolean(), reason: z.string().optional(), status: z.literal("blocked").optional(), bodyMatches: z.boolean().optional(),
  ssim: z.number().optional(), dom: z.number().optional(), io: z.boolean().optional(),
  legacyStatus: z.number().optional(), targetStatus: z.number().optional(),
  legacy: delta.optional().catch(undefined), target: delta.optional().catch(undefined),
}))) });
const authorization = z.object({ passed: z.boolean(), matrix: z.array(z.object({
  role: z.string(), side: z.string(), search: z.number(), registration: z.number(), vitals: z.number(), passed: z.boolean(),
})) });
const usage = z.object({ input: z.number(), cached: z.number(), output: z.number() });
const tokenCount = z.number().int().nonnegative();
const codexTelemetry = z.array(z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("request"), input: tokenCount, cached: tokenCount, output: tokenCount, reasoning: tokenCount }),
  z.object({ kind: z.literal("tool"), tool: z.enum(["exec_command", "write_stdin", "apply_patch", "update_plan", "view_image",
    "function_call", "custom_tool_call", "local_shell_call", "tool_search_call", "web_search_call", "image_generation_call"]) }),
]));
const receipt = z.object({
  model: z.string().optional(), runtime: z.string(), usage: usage.optional(),
  telemetry: codexTelemetry.optional().catch(undefined),
  startedAt: z.string().optional(), finishedAt: z.string().optional(),
});
const task = z.object({ label: z.string(), budgets: z.object({ perTurnRawTokens: z.number(), perTurnUncachedTokens: z.number().optional() }) });
const agent = z.object({ metadata: z.object({ name: z.string() }), status: z.object({ phase: z.string().optional() }).optional() });
const outcome = z.object({ status: z.string() });
const budgetReceipt = z.object({ stoppedForBudget: z.boolean(), runTotalRawTokens: z.number().nonnegative().optional(),
  takeoverEstimate: takeoverBudgetEstimate.optional() });
const decoder = z.object({ passed: z.boolean(), mismatch: z.number(), maxExactMismatch: z.number() });
const browser = z.object({ passed: z.boolean(), results: z.record(z.string(), z.array(z.object({ id: z.string(), passed: z.boolean() }))) });
const compiler = z.array(z.object({ id: z.string(), tool: z.string(), passed: z.boolean(),
  elapsedMs: z.number().optional(), failure: z.string().optional() }));
const contract = z.object({ passed: z.boolean(), failures: z.array(z.string()) });
const promotion = z.object({ passed: z.boolean(), commit: z.string().regex(/^[a-f0-9]{40}$/), port: z.number().int() });

/** Run Directory. */
export async function runDirectory(root: string, id: string) {
  if (!runId.safeParse(id).success) return;
  try {
    const expected = path.join(await realpath(root), id);
    if (await realpath(expected) === expected && (await stat(expected)).isDirectory()) return expected;
  } catch { return; }
}

/** Returns contained File. */
export async function containedFile(root: string, relative: string) {
  const parts = relative.split("/");
  if (!parts.every(value => segment.test(value))) return;
  try {
    const base = await realpath(root);
    const full = path.join(base, ...parts);
    if (await realpath(full) !== full) return;
    const info = await stat(full);
    if (info.isFile() && info.size <= 12_000_000) return full;
  } catch { return; }
}

export const nfrSchemaFile = (root: string) => containedFile(root, "nfr_schema.json");

async function json<T>(root: string, relative: string, schema: z.ZodType<T>): Promise<T | undefined> {
  const file = await containedFile(root, relative);
  if (!file) return;
  try { return schema.parse(JSON.parse(await readFile(file, "utf8"))); } catch { return; }
}

/** Run Status. */
export const runStatus = (root: string) => json(root, "status.json", status);
/** Defines missing File Exclusions. */
export const missingFileExclusions = (root: string) => json(root, "inventory/decision-metrics.json", z.object({
  missingExclusions: z.array(z.string()),
  exclusionCandidates: z.array(z.object({ path: z.string(), category: z.enum(fileCategories) })).optional(),
}));

async function names(root: string, directory: string, directories: boolean) {
  try {
    const base = await realpath(root);
    const full = directory ? path.join(base, directory) : base;
    if (await realpath(full) !== full) return [];
    return (await readdir(full, { withFileTypes: true })).filter(entry =>
      segment.test(entry.name) && (directories ? entry.isDirectory() : entry.isFile())).map(entry => entry.name).sort();
  } catch { return []; }
}

/** Report List. */
export async function reportList(root: string) {
  const ids = (await names(root, "", true)).filter(id => runId.safeParse(id).success);
  return (await Promise.all(ids.map(async id => {
    const item = await artifacts(path.join(root, id), false);
    if (!item.status && !item.parity && !item.coverage && !item.authorization) return null;
    return { id, state: item.status?.state ?? item.parity?.status ?? (item.authorization?.passed ? "passed" : "evidence"),
      at: item.status?.at ?? (await stat(path.join(root, id))).mtime.toISOString() };
  }))).filter(item => item !== null);
}

/** Returns artifacts. */
export async function artifacts(root: string, detail = true, twinState?: TwinState) {
  const [recordedStatus, links, parity, roles, colour, browserChecks, builds, generationBudget, generationPlanRevision, dispatchRevision] = await Promise.all([
    runStatus(root), json(root, "coverage.json", coverage), json(root, "parity.json", twin),
    json(root, "authorization.json", authorization), json(root, "decoder-parity.json", decoder),
    json(root, "workflow.json", browser), json(root, "compiler.json", compiler),
    readGenerationBudget(root).catch(() => undefined),
    json(root, revisionReceipt, revisionSummary),
    json(root, dispatchRevisionFile, dispatchRevisionSummary),
  ]);
  const common = { status: recordedStatus, coverage: links?.coverage, parity, authorization: roles, colour, browser: browserChecks, builds, generationBudget,
    generationPlanRevision, dispatchRevision };
  if (!detail) return { ...common, turns: [], docs: [] as string[], architecture: [] as (typeof architectureFiles)[number][], images: [] as string[], checks: [], twins: [], budgetStopped: false, rawTokens: 0, estimatedTakeoverTokens: 0, twinPlanning: undefined };
  const progress = readRunProgress(root, containedFile);
  const source = await json(root, twinSourceAnalysisFile, twinAnalysisSchema);
  const twinPlanning = source && {
    source, domains: await json(root, twinAnalysisFile, twinAnalysisSchema),
    iterations: (await Promise.all(Array.from({ length: 5 }, async (_, index) => {
      const iteration = index + 1;
      const plan = await json(root, twinTaskPlanFile(iteration), twinTaskPlanSchema);
      return plan?.iteration === iteration ? { plan, receipt: await json(root, twinIterationFile(iteration), twinIterationSchema) } : undefined;
    }))).filter(item => item !== undefined),
  };
  const latest = twinPlanning?.iterations.at(-1);
  const model = await json(root, "architecture-model.json", architectureManifest);
  const active = twinState?.transitions.at(-1);
  const verified = active && twinState?.transitions.findLast(event => event.iteration === active.iteration && event.artifacts);
  const qualified = active ? !!verified?.commit && verified.commit === model?.candidate?.revision &&
    verified.iteration === model?.verifiedIteration && !active.retrying :
    model?.verifiedIteration === (latest?.plan.iteration ?? 1) &&
    model?.candidate?.revision === recordedStatus?.commit && !!recordedStatus?.commit && !latest?.receipt?.retrying;
  const architecture = (await Promise.all(architectureFiles.filter(file => file.startsWith("architecture-baseline") ||
    (file === "architecture-model.json" && model && !model.candidate) ||
    (qualified && (!active || verified?.artifacts?.some(pointer => pointer === file))))
    .map(async file => await containedFile(root, file) ? file : undefined))).filter(file => file !== undefined);
  const architectureReports = (await Promise.all(["inventory/architecture-contract.json", "inventory/architecture-verdict.json"]
    .map(async file => await containedFile(root, file) ? file : undefined))).filter(file => file !== undefined);
  const turns = (await Promise.all((await names(root, "agent", true)).map(async id => {
    const dir = `agent/${id}`;
    const [record, spec, result, files, resource, finished] = await Promise.all([
      json(root, `${dir}/output/receipt.json`, receipt), json(root, `${dir}/input/task.json`, task),
      json(root, `${dir}/output/result.json`, verdict), names(root, `${dir}/output`, false),
      json(root, `${dir}/agentrun.json`, agent),
      json(root, `${dir}/output/result.json`, outcome),
    ]);
    return { id, label: spec?.label ?? id, budget: spec?.budgets.perTurnRawTokens, uncachedBudget: spec?.budgets.perTurnUncachedTokens,
      job: resource && `${resource.metadata.name}-job`, phase: finished?.status ?? resource?.status?.phase,
      ...record, result, images: files.filter(file => file.endsWith(".png")).map(file => `${dir}/output/${file}`) };
  })));
  const [docNames, receipts, contactSheet, contractGate, promoted, inventory] = await Promise.all([
    names(root, "docs", false), names(root, "receipts", false), containedFile(root, "contact-sheet.png"),
    json(root, "contract.json", contract), json(root, "promotion.json", promotion),
    json(root, "inventory-coverage-reviewed.json", inventoryCoverage)
      .then(reviewed => reviewed ?? json(root, "inventory-coverage.json", inventoryCoverage)),
  ]);
  const presentation = /^(?:\d+-)?architecture-presentation-(?:baseline|candidate)(?:-iteration-\d+)?(?:\.json)?$/;
  const budgets = await Promise.all(receipts.filter(file => file.endsWith(".json")).map(async file =>
    ({ file, receipt: await json(root, `receipts/${file}`, budgetReceipt) })));
  const budgetStopped = budgets.some(({ file, receipt }) => !presentation.test(file) && receipt?.stoppedForBudget) ||
    turns.some(turn => !presentation.test(turn.label) && turn.phase === "budget-exceeded");
  const rawTokens = budgets.reduce((max, { receipt }) => Math.max(max, receipt?.runTotalRawTokens ?? 0), 0);
  const estimatedTakeoverTokens = budgets.reduce((sum, { receipt }) => sum + (receipt?.takeoverEstimate?.rawTokens ?? 0), 0);
  const docs = docNames.filter(file => file.endsWith(".md")).map(file => `docs/${file}`);
  const legacy = turns.filter(turn => turn.label === "legacy").flatMap(turn => turn.images);
  const target = turns.filter(turn => turn.label === "target").flatMap(turn => turn.images);
  const twins = legacy.flatMap(reference => {
    const name = path.basename(reference);
    const match = target.find(file => path.basename(file) === name);
    return match ? [{ name: path.basename(name, ".png"), reference, target: match }] : [];
  });
  return { ...common, progress: await progress, docs, architecture, architectureReports, contract: contractGate, promotion: promoted, inventory, twinPlanning,
    nfrContractAvailable: Boolean(await nfrSchemaFile(root)), turns: turns.map(({ images: _images, result: _result, ...turn }) => turn),
    images: [...(contactSheet ? ["contact-sheet.png"] : []), ...turns.flatMap(turn => turn.images)], twins, budgetStopped, rawTokens, estimatedTakeoverTokens,
    checks: turns.flatMap(turn => turn.result ? [{ label: turn.label, ...turn.result }] : []) };
}
