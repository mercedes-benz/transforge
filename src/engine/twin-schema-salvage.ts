// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { constants } from "node:fs";
import { cp, mkdtemp, open, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { graphSchema } from "../../modules/graph-domain-builder/index.ts";
import type { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { salvageLocalGraph } from "../../modules/twin-browser-api/schema-salvage.ts";
import { writeJson } from "./fsutil.ts";
import { twinJobs, type TwinJobs } from "./twin-jobs.ts";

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
    const report = await open(path.join(workspace, "schema-graph.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const output = await report.stat();
      if (!output.isFile() || output.size > 12_000_000) throw new Error("Invalid schema salvage Job output.");
      const graph = graphSchema.parse(JSON.parse(await report.readFile("utf8")));
      await writeJson(path.join(runDir, "schema-graph.json"), graph);
      return graph;
    } finally { await report.close(); }
  } finally { await rm(workspace, { recursive: true, force: true }); }
}
