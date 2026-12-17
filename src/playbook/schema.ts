// Implements schema.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { historicalFrameAttribute, readPlaybookAsset } from "../../modules/playbook-asset-paths.ts";
import { dispatchProofProfile } from "../checks/legacy-dispatch-pairs.ts";
import { documentationConfig } from "../../modules/doc-runner/index.ts";
import { trackArchetypes } from "../engine/legacy-plan.ts";
import { nfrSchema } from "./nfr-schema.ts";

/** Defines salvage Kinds. */
export const salvageKinds = ["images", "records", "sequences", "graph", "events", "composition", "framemap"] as const;
/** Describes salvage Kind. */
export type SalvageKind = (typeof salvageKinds)[number];
const id = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const press = z.strictObject({ key: z.string().min(1).max(32), holdMs: z.number().int().min(0).max(5000).optional() });
const expectation = z.strictObject({ selector: z.string().min(1), attr: z.string().min(1),
  equals: z.string().optional(), changed: z.literal(true).optional(), min: z.number().optional(), max: z.number().optional(),
  /** the numeric attribute must have changed by at least this much since before the step's key press (negative = decreased) */
  minDelta: z.number().optional() })
  .refine(e => e.equals !== undefined || e.changed || e.min !== undefined || e.max !== undefined || e.minDelta !== undefined, "an expectation needs equals, changed, min, max or minDelta");
const invocation = z.strictObject({ cmd: z.string().min(1), args: z.array(z.string()).default([]) });
const frameStep = z.strictObject({
  loadLevel: z.number().int().min(1).max(999).optional(),
  advance: z.strictObject({ keys: z.array(press.shape.key).max(8).default([]), ticks: z.number().int().min(0).max(300).default(1) }),
  state: z.array(z.strictObject({ field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
    equals: z.union([z.string().max(100), z.boolean(), z.number(), z.null()]).optional(),
    min: z.number().optional(), max: z.number().optional(), minDelta: z.number().optional(), delta: z.number().optional(),
  }).refine(e => e.equals !== undefined || e.min !== undefined || e.max !== undefined || e.minDelta !== undefined || e.delta !== undefined)).min(1),
});
const scenarioStep = z.union([z.strictObject({ press: press.optional(), expect: z.array(expectation).min(1) }), frameStep]);
const modelSlot = z.enum(["primary", "secondary"]);
const defaultAgentImages = { codex: "tf4/agent-codex:0.1.0", fake: "tf4/agent-fake:0.1.0",
  "validator-browser": "tf4/agent-validator-browser:0.1.0", "controller-browser": "tf4/agent-controller-browser:0.1.0" };

const semver = z.string().regex(/^\d+\.\d+\.\d+$/);
const javaStack = z.strictObject({ java: z.number().int().positive(), springBoot: semver, react: semver });
const dotnetStack = z.strictObject({ dotnet: z.number().int().min(10), aspnetCore: semver, react: semver });
/** Describes the playbook target stack. */
export type TargetStack = z.infer<typeof javaStack> | z.infer<typeof dotnetStack>;

/** Defines playbook Schema. */
export const playbookSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/), title: z.string().min(1),
  targetStack: z.union([javaStack, dotnetStack]).optional(),
  parityEngines: z.array(z.enum(["spider", "stagehand", "jmeter"])).max(3)
    .refine(engines => new Set(engines).size === engines.length).optional(),
  skills: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/)).max(30).optional(),
  spec: z.strictObject({ nfrSchema, svfPdf: z.strictObject({
    nfr: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
    protocol: z.literal("svf-pdf-v1"),
    endpoint: z.literal("/v1/render"),
  }).optional() }).refine(spec => !spec.svfPdf ||
    spec.nfrSchema.some(row => row.id === spec.svfPdf?.nfr && row.twinModule === "headless-pdf")).optional(),
  interactiveParity: z.strictObject({ inventory: id, minSsim: z.number().min(0.98).max(1), remoteOnly: z.literal(true).optional() }).optional(),
  legacyInventory: z.enum(["laravel", "dotnet", "spring-mvc"]).optional(),
  webTemplate: z.strictObject({ npm: z.string().regex(/^assets\/npm\/[a-z0-9][\w.-]{0,60}$/) }).optional(),
  inventorySettings: z.strictObject({ sqlDialect: z.string().regex(/^[a-z][a-z0-9_-]{0,19}$/) }).optional(),
  layoutContext: z.strictObject({
    templateRoot: z.string().regex(/^(?!.*\.\.)[\w./-]{1,120}$/), templateExtension: z.string().regex(/^[\w.-]{1,20}$/),
    nameSeparator: z.string().min(1).max(4),
    references: z.array(z.string().max(200).refine(source => {
      try { return new RegExp(`${source}|`).exec("")!.length === 2; } catch { return false; }
    }, "a template reference needs exactly one capture group")).min(1).max(20),
  }).optional(),
  legacyDispatch: z.strictObject({
    strategy: z.literal("struts-selector-evidence"),
    proofs: dispatchProofProfile.optional(),
    tags: z.array(z.strictObject({
      name: z.string().regex(/^[\w-]+:[\w-]+$/).max(80),
      pathAttribute: z.string().regex(/^[\w-]+$/).max(40),
      methodAttribute: z.string().regex(/^[\w-]+$/).max(40),
      parameter: z.string().regex(/^[A-Za-z_$][\w$]*$/).max(40),
    })).max(30),
    submitHelpers: z.array(z.strictObject({
      name: z.string().regex(/^[A-Za-z_$][\w$]*$/).max(80),
      pathArgument: z.number().int().min(0).max(16),
      targetArgument: z.number().int().min(0).max(16),
    }).refine(helper => helper.pathArgument !== helper.targetArgument)).max(30),
  }).optional(),
  tracks: z.array(z.strictObject({ id, archetype: z.enum(trackArchetypes), dependsOn: z.array(id).default([]),
    globs: z.array(z.string().max(240).regex(/^[\w.*?/-]+$/)
      .refine(glob => glob.split("/").every(segment => segment && segment !== "." && segment !== ".."))).min(1).max(40).optional(),
  })).min(1).max(20).optional(),
  salvage: z.strictObject({ categories: z.array(z.strictObject({
    id, kind: z.enum(salvageKinds), required: z.boolean().default(true),
    output: z.string().regex(/^salvaged\/[a-z][a-z0-9_-]*\.json$/), prompt: z.string().min(1), check: z.string().min(1),
    /** records only: regex template with <name>; a rule's `symbol` must be defined on the cited line. */
    definitionPattern: z.string().includes("<name>").optional(),
    frameAttribute: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)
      .refine(key => !["ref", "frameId", "dx", "dy", "citation", "constructor", "prototype"].includes(key)).optional(),
    /** graph: at least this many nodes must have a link; links must name existing nodes. */
    minLinkedRooms: z.number().int().min(1).optional(),
    /** category ids whose verified outputs this category cross-references: art frames, graph tiles, animation sequences. */
    uses: z.strictObject({ frames: id.optional(), tiles: id.optional(), sequences: id.optional() }).optional(),
    /** composition: tile codes in the used graph are reduced with this bitmask before matching piece ids. */
    tileTypeMask: z.number().int().min(1).max(65535).optional(),
  })).min(1) }),
  convert: z.strictObject({ moduleLineLimit: z.number().int().positive().optional(), slices: z.array(z.strictObject({
    id, scope: z.string().min(1), dependsOn: z.array(id).default([]), consumes: z.array(id).default([]),
    ruleFiles: z.array(z.string().regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.mjs$/)).optional(),
    writeScopes: z.array(z.string().min(1)).min(1), scenarios: z.array(id).min(1),
  })).min(1) }),
  validate: z.strictObject({ build: invocation, serve: invocation.extend({ port: z.number().int().min(1024).max(65535) }),
    entry: z.string().default("/"),
    /** Advisory exploration by the controller block when the validator fails or the composite mismatch exceeds compositeThreshold. */
    control: z.strictObject({ mode: z.enum(["scripted", "stagehand"]).default("stagehand"), goals: z.array(z.string().min(1)).min(1), reference: z.string().optional(),
      compositeThreshold: z.number().gt(0).max(1).default(0.15), budget: z.number().int().positive().default(300000), statusSelector: z.string().optional() }).optional(),
    scenarios: z.array(z.strictObject({ id, steps: z.array(scenarioStep).default([]),
      composite: z.strictObject({ canvas: z.string().default("canvas"), room: z.string().default("first"), maxMismatch: z.number().min(0).max(1),
        nativePixels: z.literal(true).optional(),
        maxNativeMismatch: z.number().min(0).max(1).optional(),
        comparisonGrid: z.strictObject({ width: z.number().int().min(1).max(2048), height: z.number().int().min(1).max(2048) }).optional(),
        reference: z.strictObject({ file: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*\.png$/), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
        overlays: z.array(z.strictObject({ frameId: z.string().min(1), x: z.number().int(), y: z.number().int(),
          mask: z.enum(["sta", "ora", "and", "xor", "transparent"]), mirror: z.literal(true).optional() })).max(24).optional(),
      }).refine(item => !item.reference || !item.overlays, "an independent reference cannot have generated overlays").optional() })
      .refine(item => item.steps.length > 0 || item.composite, "a scenario needs steps or a composite check")).min(1) }),
  /** Agent runtime -> container image (pluggable: codex, claude-code, devin, fake). */
  agent: z.strictObject({ runtime: z.string().min(1).default("codex"), images: z.record(z.string(), z.string().min(1)).default(defaultAgentImages),
    models: z.strictObject({ validation: modelSlot.optional(), summary: modelSlot.optional() }).optional(),
  }).prefault({}),
  loop: z.strictObject({ maxConvertIterations: z.number().int().min(1).max(10),
    stagnationWindow: z.number().int().min(2).max(10).optional() }),
  budgets: z.strictObject({ perTurnRawTokens: z.number().int().positive(), perRunRawTokens: z.number().int().positive(),
    slicePlanningTokens: z.number().int().positive().optional(),
    tracks: z.record(id, z.strictObject({ sliceRawTokens: z.number().int().positive() })).optional() })
    .refine(budget => budget.slicePlanningTokens === undefined || budget.slicePlanningTokens <= budget.perTurnRawTokens,
      "The slice planning budget cannot exceed the raw turn cap."),
  assetPolicy: z.strictObject({ default: z.enum(["original-recreation", "decoded-original"]) }),
  documentation: documentationConfig.optional(),
}).superRefine((playbook, context) => {
  const categories = new Set(playbook.salvage.categories.map(item => item.id));
  const scenarios = new Set(playbook.validate.scenarios.map(item => item.id));
  const slices = new Set<string>();
  const trackIds = new Set(playbook.tracks?.map(track => track.id));
  for (const [track, budget] of Object.entries(playbook.budgets.tracks ?? {})) {
    if (!trackIds.has(track)) context.addIssue({ code: "custom", message: `budget names unknown track ${track}` });
    if (budget.sliceRawTokens > playbook.budgets.perTurnRawTokens)
      context.addIssue({ code: "custom", message: `track ${track} slice budget exceeds the raw turn cap` });
  }
  if (categories.size !== playbook.salvage.categories.length) context.addIssue({ code: "custom", message: "duplicate salvage category" });
  if (playbook.interactiveParity && !playbook.salvage.categories.some(category =>
    category.id === playbook.interactiveParity!.inventory && category.kind === "graph" && category.required))
    context.addIssue({ code: "custom", message: "Interactive parity requires a mandatory graph inventory." });
  for (const slice of playbook.convert.slices) {
    for (const dependency of slice.dependsOn) if (!slices.has(dependency)) context.addIssue({ code: "custom", message: `slice ${slice.id} depends on unknown or later slice ${dependency}` });
    for (const consumed of slice.consumes) if (!categories.has(consumed)) context.addIssue({ code: "custom", message: `slice ${slice.id} consumes unknown category ${consumed}` });
    for (const scenario of slice.scenarios) if (!scenarios.has(scenario)) context.addIssue({ code: "custom", message: `slice ${slice.id} names unknown scenario ${scenario}` });
    slices.add(slice.id);
  }
});
/** Describes playbook. */
export type Playbook = z.infer<typeof playbookSchema>;

/** Load Playbook. */
export async function loadPlaybook(file: string, contents?: string): Promise<Playbook> {
  const spec = playbookSchema.parse(parse(contents ?? await readPlaybookAsset(file)));
  if (contents !== undefined) for (const category of spec.salvage.categories) {
    if (category.kind === "framemap") category.frameAttribute ??= historicalFrameAttribute(file, category.id);
  }
  return spec;
}

/** Load Conversion Rules. */
export async function loadConversionRules(file: string, files: string[]): Promise<string[]> {
  return Promise.all(files.map(async name =>
    `### ${name}\n\`\`\`js\n${await readPlaybookAsset(path.join(path.dirname(file), name))}\n\`\`\``));
}
