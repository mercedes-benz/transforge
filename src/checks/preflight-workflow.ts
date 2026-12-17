// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomBytes } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { PostgresGraph } from "../../modules/graph-domain-builder/index.ts";
import { twinDrivers } from "../../projects/twin-drivers.ts";
import { agentNamespace, agentRunManifest, agentRunName, kubectl, managedTakeoverAnnotation } from "../agents/crossplane.ts";
import type { ReceiptAsset } from "../agents/assets.ts";
import { projectedAssets } from "../agents/mount-assets.ts";
import { registerTwinGeneration } from "../engine/twin-generation.ts";
import { twinJobs } from "../engine/twin-jobs.ts";
import { models } from "../engine/run-options.ts";
import { salvageTwinGraph } from "../engine/twin-schema-salvage.ts";
import type { Esb } from "../esb/index.ts";

type Registration = Parameters<typeof registerTwinGeneration>[1];
type Report = (stage: string, data: object) => void;
export function reportLegacySkips(report: Report, unavailable?: string) {
  const reason = unavailable && `legacy runtime unavailable (${unavailable})`;
  for (const stage of ["legacy-readiness", "legacy-roles"])
    report(stage, { skipped: true, ...(reason && { reason }) });
  if (reason) for (const stage of ["legacy-browser", "legacy-vs-target"])
    report(stage, { status: "blocked", reason });
}
export function preparationBus(report: Report, allowSalvageJob: boolean) {
  const preparation = ["assets:snapshot", "twin:prepare", ...(allowSalvageJob ? ["twin:salvage-schema"] : []), "twin:architecture-baseline"];
  let next = 0;
  const deny = (): never => { throw new Error("Dry replay cannot dispatch or run stages after preparation."); };
  const esb: Esb = {
    register: (_name, work) => work, launch: deny, start: deny, waitForApproval: deny, receive: deny,
    result: deny, status: deny, shutdown: deny,
    async step(name, action) {
      if (name !== preparation[next]) return deny();
      const begin = Date.now();
      const result = await action();
      next++;
      report(name, { elapsedMs: Date.now() - begin, ...(Array.isArray(result) ? { assets: result.length } : {}) });
      return result;
    },
  };
  return { esb, prepared: () => next === preparation.length };
}

export async function createPreflightRunDir(runsRoot: string) {
  const directory = path.join(runsRoot, `preflight-${randomBytes(16).toString("hex")}`);
  await mkdir(directory, { mode: 0o700 });
  return directory;
}

export async function replayPreparation(repo: string, runsRoot: string, projectFile: string, playbookFile: string,
  oldApplicationUrl: string | undefined, databaseUrl: string, report: Report, allowSalvageJob: boolean, unavailable?: string) {
  const runDir = await createPreflightRunDir(runsRoot);
  const runId = path.basename(runDir);
  const { esb, prepared } = preparationBus(report, allowSalvageJob);
  const stopped = new Error("Reached the no-dispatch boundary.");
  const graph = new PostgresGraph(databaseUrl);
  let plan: { config: Parameters<Registration["agentFor"]>[0]; assets: ReceiptAsset[] } | undefined;
  try {
    const run = registerTwinGeneration(esb, {
      repo, runsRoot, drivers: twinDrivers, snapshotAssets: async (_id, assets) => assets,
      salvage(settings, checkout, sourceRoot, directory) {
        if (!allowSalvageJob) throw new Error("Kubernetes salvage Jobs were not authorized.");
        const jobs = twinJobs(directory);
        if (!jobs) throw new Error("Preflight schema salvage requires the Kubernetes gate executor.");
        return salvageTwinGraph(settings, checkout, sourceRoot, directory, jobs);
      },
      saveGraph: async (id, snapshot) => {
        if (!snapshot.nodes.length) throw new Error("Preflight produced an empty graph.");
        await graph.verifyWrite(id, snapshot);
        report("graph-write-rolled-back", { nodes: snapshot.nodes.length, links: snapshot.links.length });
      },
      agentFor(config, _runDir, assets) {
        if (!prepared() || !assets) throw new Error("Dry replay did not record its expected preparation stages.");
        plan = { config, assets };
        throw stopped;
      },
    });
    try {
      await run({ runId, projectFile, playbookFile, agentId: "codex", options: { ...models, agentId: "codex",
        oldApplicationUrl, modes: { sameLookAndFeel: true,
          salvageAndDomainGraph: allowSalvageJob, strictTwinParity: true, legacyRuntimeUnavailable: unavailable } } });
    } catch (error) {
      if (error !== stopped) throw error;
    }
    if (!plan) throw new Error("Dry replay did not reach the no-dispatch boundary.");
    if (!allowSalvageJob) report("twin:salvage-schema", { skipped: true, reason: "Kubernetes salvage Jobs were not authorized; graph write not checked." });
    report("replay", { agentDispatch: "blocked", schemaSalvage: allowSalvageJob ? "checked" : "skipped" });
    return plan;
  } finally { await rm(runDir, { recursive: true, force: true }); }
}

type BrowserTurn = { label: string; image: string; mode: "scripted" | "stagehand"; budget: number; timeout: number; secretName?: string };
export function preflightBrowserTurns<T extends { label: string }>(turns: T[], unavailable?: string) {
  return unavailable ? turns.filter(turn => turn.label !== "legacy") : turns;
}
export async function dryRunTurns(runId: string, plan: Awaited<ReturnType<typeof replayPreparation>>, browser: BrowserTurn[],
  report: Report, control = kubectl) {
  const { config, assets } = plan;
  const generation = (config.slices ? config.outputs.map(output => `generate-${output}`) : ["generate"]).map(label => ({
    label, runtime: config.runtime, image: config.image, rawTokenBudget: config.rawTokenBudget, timeoutSeconds: 3600, generation: true,
  }));
  const turns = [...generation, ...browser.map(turn => ({
    label: turn.label, runtime: "controller-browser", image: turn.image, rawTokenBudget: turn.budget, timeoutSeconds: turn.timeout,
    secretName: turn.secretName, controllerMode: turn.mode, vnc: process.env.TF4_BROWSER_VNC === "1",
  }))];
  let modelImage: string | undefined;
  for (const [index, turn] of turns.entries()) {
    const number = String(index + 1).padStart(3, "0");
    const name = agentRunName(`twin-${runId}`, number);
    const generationAssets = "generation" in turn ? projectedAssets(runId, name, assets, "admission-only", true) : undefined;
    const manifest = agentRunManifest({ ...turn, name, namespace: agentNamespace(), runDir: `${runId}/agent/${number}-${turn.label}`,
      env: {}, assets: generationAssets });
    if ("generation" in turn) modelImage = manifest.spec.image;
    await control(["create", "--dry-run=server", "--request-timeout=15s", "-f", "-"],
      JSON.stringify({ ...manifest, metadata: { ...manifest.metadata, annotations: { [managedTakeoverAnnotation]: "true" } } }));
    report("server-dry-run", { label: turn.label });
  }
  if (config.runtime !== "codex" || !modelImage) throw new Error("A model tool probe is not defined for the planned runtime.");
  return modelImage;
}
