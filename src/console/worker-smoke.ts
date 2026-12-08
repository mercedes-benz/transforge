// Runs a credential-free executable fixture through the production worker queue.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CrossplaneRunner } from "../agents/crossplane.ts";
import type { DbosEsb } from "../esb/dbos.ts";

/** Defines worker Smoke Workflow. */
export const workerSmokeWorkflow = "tf4.worker-workspace-smoke";
const fakeScript = `import { execFileSync } from "node:child_process";
export default ({ workspace }) => execFileSync(workspace + "/probe.sh", { encoding: "utf8" }).trim();`;

/** Registers the fixed fake job only on workers configured with a pinned image. */
export function registerWorkerSmoke(esb: DbosEsb, runsRoot: string, fakeImage: string | undefined) {
  if (!fakeImage) return;
  if (!/^[a-z0-9][a-z0-9./:_-]*\/agent-fake@sha256:[a-f0-9]{64}$/.test(fakeImage))
    throw new Error("The worker workspace probe requires a digest-pinned fake image.");
  esb.register(workerSmokeWorkflow, async () => {
    const id = esb.workflowId();
    if (!id || !/^tf4-worker-smoke-[a-f0-9]{32}$/.test(id)) throw new Error("Invalid workspace smoke workflow ID.");
    return esb.step("execute-fake-workspace", async () => {
      const workspace = await mkdtemp(path.join(tmpdir(), "tf4-worker-smoke-"));
      try {
        await writeFile(path.join(workspace, "probe.sh"), '#!/bin/sh\nprintf "%s\\n" "queued executable workspace verified"\n', { mode: 0o750 });
        const runDir = path.join(runsRoot, id);
        await mkdir(runDir, { recursive: true });
        const runner = new CrossplaneRunner({ runsRoot, runDir, runtime: "fake", images: { fake: fakeImage }, fakeScript });
        const outcome = await runner.execute({ label: "workspace-smoke", runtime: "fake",
          task: { kind: "aks-worker-smoke" }, prompt: "", budget: 1000, timeoutSeconds: 120, workspace });
        if (outcome.result.status !== "completed" || outcome.result.summary !== "queued executable workspace verified")
          throw new Error("AgentRun did not execute the POSIX fixture.");
        return { summary: outcome.result.summary, runDir };
      } finally { await rm(workspace, { recursive: true, force: true }); }
    });
  });
}
