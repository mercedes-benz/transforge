// Renders architecture locally from a pinned twin checkout and optional saved salvage graph.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadTwinPlaybook } from "../modules/twin-browser-api/playbook.ts";
import { salvageLocalGraph } from "../modules/twin-browser-api/schema-salvage.ts";
import { readRunAssets } from "../src/agents/assets.ts";
import { gitAsync, writeJson } from "../src/engine/fsutil.ts";
import { readArchitectureGraph, writeArchitecture } from "../src/engine/twin-architecture.ts";
import { loadTwinProject } from "../src/engine/twin-generation.ts";

const { values } = parseArgs({ options: { project: { type: "string" }, playbook: { type: "string" },
  source: { type: "string" }, out: { type: "string" }, graph: { type: "string" }, salvage: { type: "boolean" },
  agent: { type: "string", default: "codex" },
  candidate: { type: "string" }, "candidate-revision": { type: "string" } } });
if (!values.project || !values.playbook || !values.out || (values.graph && values.salvage) ||
    Boolean(values.candidate) !== Boolean(values["candidate-revision"]))
  throw new Error("Supply --project, --playbook and --out; optionally --source, --graph or --salvage, and --candidate with --candidate-revision.");
const project = await loadTwinProject(values.project);
const source = path.resolve(values.source ?? project.source.repo);
const output = path.resolve(values.out);
const assets = await readRunAssets(process.cwd(), path.resolve(values.playbook), values.agent);
let graph = values.graph ? await readArchitectureGraph(values.graph) : undefined;
if (values.salvage) {
  if (await gitAsync(source, ["rev-parse", "HEAD"]) !== project.source.commit ||
      await gitAsync(source, ["status", "--porcelain", "--untracked-files=all", "--ignored=matching"]))
    throw new Error("Local salvage requires a clean checkout at the pinned revision.");
  await mkdir(output, { recursive: true });
  const playbook = await loadTwinPlaybook(values.playbook);
  graph = await salvageLocalGraph(playbook.salvage, path.join(source, project.sourceRoot), output);
  await writeJson(path.join(output, "schema-graph.json"), graph);
}
await writeArchitecture(output, source, { side: "baseline", revision: project.source.commit, assets, graph });
if (values.candidate && values["candidate-revision"]) await writeArchitecture(output, path.resolve(values.candidate), {
  side: "candidate", revision: values["candidate-revision"], contract: project.runtimeContract,
});
process.stdout.write(`Architecture artifacts: ${output}\n`);
