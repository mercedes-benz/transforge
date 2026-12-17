// Implements business parity.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import { z } from "zod";
import { compareLookAndFeel } from "../../images/shared/look-and-feel.mjs";
import { PostgresGraph } from "../../modules/graph-domain-builder/index.ts";
import { graphEmbedder } from "../../modules/graph-domain-builder/embedding.ts";
import { CrossplaneRunner } from "../agents/crossplane.ts";
import { modelJobEmbedding } from "../agents/graph-embedding.ts";
import { salvageOutputSchema } from "../checks/schemas.ts";
import { databaseUrlFromEnv } from "../esb/dbos.ts";
import { parityScreen, type ParityScreen } from "../project/parity-schema.ts";
import type { ResolvedProject } from "../project/resolve.ts";
import { requestLegacy, waitForLegacySignIn } from "./legacy-session.ts";

const graph = salvageOutputSchema("graph");
type Inventory = Extract<z.infer<typeof graph>, { kind: "graph" }>;
/** Describes business Slice. */
export type BusinessSlice = { id: string; screens: { id: string; screen: ParityScreen }[] };

/** Returns business Slices. */
export function businessSlices(inventory: Inventory, approvedPaths: readonly string[]): BusinessSlice[] {
  const approved = new Set(approvedPaths);
  const screens = new Map(inventory.nodes.filter(node => node.data?.kind === "screen").map(node => {
    const screen = parityScreen.parse(node.data);
    if ("unknown" in node.citation || !approved.has(screen.legacyPath))
      throw new Error(`Screen ${node.id} does not have a cited, approved read-only legacy path.`);
    return [node.id, screen];
  }));
  const used = new Set<string>();
  const slices = inventory.nodes.filter(node => node.data?.kind === "business-slice").map(node => {
    if ("unknown" in node.citation) throw new Error(`Slice ${node.id} is not cited.`);
    const ids = inventory.links.filter(link => link.from === node.id && link.label === "has-screen").map(link => link.to);
    if (!ids.length || new Set(ids).size !== ids.length) throw new Error(`Slice ${node.id} needs distinct parity screens.`);
    return { id: node.id, screens: ids.map(id => {
      const screen = screens.get(id);
      if (!screen) throw new Error(`Slice ${node.id} links to a missing screen.`);
      used.add(id);
      return { id, screen };
    }) };
  });
  if (!slices.length || used.size !== screens.size || !screens.size || slices.length > 100 || screens.size > 400)
    throw new Error("Business inventory has missing or invalid slice coverage.");
  return slices;
}

/** Read Business Inventory. */
export async function readBusinessInventory(resolved: ResolvedProject, runDir: string) {
  const category = resolved.playbook.salvage.categories.find(item => item.id === resolved.playbook.interactiveParity?.inventory);
  if (!category) throw new Error("Business inventory category is missing.");
  const inventory = graph.parse(JSON.parse(await readFile(path.join(runDir, category.output), "utf8")));
  if (!("kind" in inventory) || inventory.kind !== "graph") throw new Error("Business inventory must be a graph.");
  return inventory;
}

/** Returns store Business Inventory. */
export async function storeBusinessInventory(runId: string, inventory: Inventory, model?: string) {
  const stored = new PostgresGraph(databaseUrlFromEnv());
  await stored.save(runId, {
    nodes: inventory.nodes.map(node => ({ id: node.id, name: node.id,
      kind: node.data?.kind === "screen" ? "screen" : node.data?.kind === "business-slice" ? "business-slice" : "legacy-graph",
      ...("path" in node.citation ? { source: node.citation.path.slice(0, 240) } : {}) })),
    links: inventory.links.map(link => ({ ...link, label: link.label || "links to" })),
  });
  await stored.backfillEmbeddings(graphEmbedder(model, modelJobEmbedding), model && `codex:${model}`, runId);
}

const evidence = z.object({ receipt: z.string().regex(/^[a-f0-9]{64}$/), image: z.string().max(8_000_000),
  nodes: z.array(z.object({ tag: z.string(), parent: z.string().optional(), role: z.string().nullable(),
    rect: z.tuple([z.number(), z.number(), z.number(), z.number()]), style: z.string() })).min(1).max(2000) });

/** Returns screen Verdict. */
export function screenVerdict(reference: unknown, actual: unknown, minSsim: number) {
  const frame = (input: unknown) => {
    const { image, ...data } = evidence.parse(input);
    const bytes = Buffer.from(image, "base64");
    if (bytes.length < 24 || bytes.readUInt32BE(16) !== 1280 || bytes.readUInt32BE(20) !== 800) throw new Error("Invalid screen dimensions.");
    return { ...data, image: PNG.sync.read(bytes) };
  };
  const baseline = frame(reference), candidate = frame(actual);
  const scores = compareLookAndFeel(baseline, candidate, { ssim: minSsim, dom: minSsim < 0.9 ? 0 : 1, cssLayout: 0 });
  const io = baseline.receipt === candidate.receipt;
  return { ssim: scores.ssim, dom: scores.dom, io, passed: scores.passed && (io || minSsim < 0.9) };
}

/** Check Business Slice. */
export async function checkBusinessSlice(input: {
  slice: BusinessSlice; session: string; runsRoot: string; runDir: string; validate: ResolvedProject["playbook"]["validate"]; minSsim: number;
}) {
  const { slice, session, runsRoot, runDir, validate, minSsim } = input;
  const runtime = "controller-browser";
  const runner = new CrossplaneRunner({ runsRoot, runDir, runtime, images: { [runtime]: "tf4/agent-controller-browser:0.1.0" } });
  const checks = [];
  for (const { id, screen } of slice.screens) {
    const checkId = `${slice.id}/${id}`;
    await waitForLegacySignIn(runDir, session);
    let baseline = await requestLegacy(session, "capture", screen);
    while (baseline.status === 409) {
      await waitForLegacySignIn(runDir, session);
      baseline = await requestLegacy(session, "capture", screen);
    }
    try {
      if (baseline.status !== 200) throw new Error("Legacy screen unavailable.");
      const { outputDir } = await runner.execute({ label: `compare-${id}`, runtime, prompt: "Parity screen", budget: 1, timeoutSeconds: 300,
        task: { kind: "capture-candidate", screen, validate }, copies: { build: path.join(runDir, "target"), salvaged: path.join(runDir, "salvaged") } });
      const actual = JSON.parse(await readFile(path.join(outputDir, "screen.json"), "utf8"));
      checks.push({ id: checkId, ...screenVerdict(baseline.evidence, actual, minSsim) });
    } catch { checks.push({ id: checkId, passed: false, reason: "Missing or invalid browser evidence." }); }
  }
  return checks;
}
