// Implements cli.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { BudgetedAgent } from "./agents/agent.ts";
import { CrossplaneBlocks } from "./blocks/browser.ts";
import { CrossplaneAgent, preflightCrossplane } from "./agents/crossplane.ts";
import { configuredVerifyBuilder } from "./checks/verify-image-builder.ts";
import { configuredVerifyDeployment } from "./checks/verify-deployment-producer.ts";
import { configuredRuntimeReplay } from "./checks/verify-runtime-replay.ts";
import { DbosEsb, sendApproval } from "./esb/dbos.ts";
import { runQueue } from "./esb/run-queue.ts";
import { registerRunWorkflow } from "./engine/run.ts";
import { runTwin } from "./engine/twin.ts";

const runsDir = path.resolve(process.env.TF4_RUNS_DIR ?? "runs");
const usage = "usage: tf4 run <project.yaml> --playbook <playbook.yaml> | tf4 status <runId> | tf4 approve <runId> assets --by <name> --reason <text>";

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    playbook: { type: "string" }, only: { type: "string" }, reuse: { type: "string" }, redo: { type: "string" }, "run-budget": { type: "string" }, by: { type: "string" }, reason: { type: "string" },
    "source-root": { type: "string" }, "target-root": { type: "string" }, "references-dir": { type: "string" } } });
  if (command === "run") {
    const [projectFile] = positionals;
    if (!projectFile || !values.playbook) throw new Error(usage);
    await preflightCrossplane();
    const esb = new DbosEsb();
    const workflow = registerRunWorkflow(esb, { repo: process.cwd(), runsDir, buildCandidateImage: configuredVerifyBuilder(runsDir),
      verifyDeployment: configuredVerifyDeployment(runsDir), verifyRuntimeReplay: configuredRuntimeReplay(),
      agentFor: (_id, runDir, budgets, agent, assets) =>
      new BudgetedAgent(new CrossplaneAgent({ runsRoot: runsDir, runDir, ...agent, assets }), path.join(runDir, "receipts"), budgets),
      blocksFor: (_id, runDir, agent, assets) => new CrossplaneBlocks({ runsRoot: runsDir, runDir, ...agent, assets, runtime: "validator-browser" }) });
    await esb.launch();
    await esb.registerQueue(runQueue);
    const runId = `${path.basename(projectFile, ".yaml")}-${Date.now()}`;
    console.log(values.only ? `run ${runId} started (only ${values.only})` : `run ${runId} started; it will wait at the assets gate. Approve with: tf4 approve ${runId} assets --by <name> --reason <text>`);
    const handle = await esb.start(workflow, runId, { runId, agentId: "codex", projectFile: path.resolve(projectFile), playbookFile: path.resolve(values.playbook),
      ...(values.only ? { only: values.only.split(",").map(item => item.replace(/^salvage:/, "")) } : {}), ...(values.reuse ? { reuse: values.reuse, redo: (values.redo ?? "").split(",").filter(Boolean) } : {}), ...(values["run-budget"] ? { runBudget: Number(values["run-budget"]) } : {}),
      ...(values["references-dir"] ? { referencesDir: path.resolve(values["references-dir"]) } : {}) });
    try { console.log(JSON.stringify(await handle.result(), null, 2)); } finally { await esb.shutdown(); }
  } else if (command === "twin") {
    if (!values.playbook || !values["source-root"] || !values["target-root"])
      throw new Error("usage: tf4 twin --playbook <playbook.yaml> --source-root <liquibase-root> --target-root <checkout>");
    const runDir = path.join(runsDir, `twin-${Date.now()}`);
    console.log(`Twin evidence: ${runDir}`);
    const result = await runTwin({ playbookFile: values.playbook, sourceRoot: values["source-root"], targetRoot: values["target-root"], runDir });
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "passed") process.exitCode = 1;
  } else if (command === "status") {
    const [runId] = positionals;
    if (!runId) throw new Error(usage);
    console.log(await readFile(path.join(runsDir, runId, "status.json"), "utf8").catch(() => "no status recorded yet"));
  } else if (command === "approve") {
    const [runId, gate] = positionals;
    if (!runId || gate !== "assets" || !values.by || !values.reason) throw new Error(usage);
    await sendApproval(runId, gate, { by: values.by, reason: values.reason, at: new Date().toISOString() });
    console.log(`approval for ${gate} sent to ${runId}`);
  } else throw new Error(usage);
}
main(process.argv.slice(2)).then(() => process.exit(process.exitCode ?? 0), error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
