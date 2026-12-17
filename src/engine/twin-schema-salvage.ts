// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { constants } from "node:fs";
import { cp, mkdtemp, open, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { graphSchema } from "../../modules/graph-domain-builder/index.ts";
import { schemaAnalysis } from "../../modules/salvage-java-decompiler/analyzer.ts";
import type { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { salvageLocalGraph } from "../../modules/twin-browser-api/schema-salvage.ts";
import { writeJson } from "./fsutil.ts";
import { twinJobs, type TwinJobs } from "./twin-jobs.ts";

async function readReport(file: string): Promise<unknown> {
  const report = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const output = await report.stat();
    if (!output.isFile() || output.size > 12_000_000) throw new Error("Invalid schema salvage Job output.");
    return JSON.parse(await report.readFile("utf8"));
  } finally { await report.close(); }
}

export async function salvageTwinGraph(salvage: Awaited<ReturnType<typeof loadTwinPlaybook>>["salvage"],
  checkout: string, sourceRoot: string, runDir: string, jobs: Pick<TwinJobs, "run"> | undefined = twinJobs(runDir)) {
  const source = path.join(checkout, sourceRoot);
  if (!jobs) return salvageLocalGraph(salvage, source, runDir);
  if (!salvage.job) throw new Error("Kubernetes schema salvage requires a digest-pinned playbook Job.");
  if (await realpath(source) !== source || !source.startsWith(checkout + path.sep))
    throw new Error("The schema source must stay inside the pinned checkout.");
  const workspace = await mkdtemp(path.join(runDir, "schema-salvage-"));
  try {
    await cp(source, path.join(workspace, "source"), { recursive: true, verbatimSymlinks: true });
    if (!await jobs.run({ id: "salvage-schema", workspace, ...salvage.job }))
      throw new Error("The schema salvage Job failed.");
    const graph = graphSchema.parse(await readReport(path.join(workspace, "schema-graph.json")));
    const analysis = await readReport(path.join(workspace, "schema-analysis.json")).then(value => schemaAnalysis.parse(value))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return { version: 1, status: "unavailable", reason: "Schema salvage Job did not provide analysis provenance." } as const;
      });
    if ("graph" in analysis && !isDeepStrictEqual(graph, analysis.graph)) throw new Error("Schema salvage Job reports do not match.");
    await writeJson(path.join(runDir, "schema-analysis.json"), analysis);
    await writeJson(path.join(runDir, "schema-graph.json"), graph);
    return graph;
  } finally { await rm(workspace, { recursive: true, force: true }); }
}
