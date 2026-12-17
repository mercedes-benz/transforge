// Implements worker.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { twinDrivers } from "../../projects/twin-drivers.ts";
import { startConfiguredAgentRunWatch } from "../agents/agentrun-watch.ts";
import { closeSharedBus } from "../esb/bus/index.ts";
import { runRuntime } from "./runtime.ts";

if (!process.env.TF4_DATABASE_URL) throw new Error("TF4_DATABASE_URL is required for the Grid worker.");
const runtime = runRuntime(process.cwd(), path.resolve(process.env.TF4_RUNS_DIR ?? "runs"), twinDrivers);
const readiness = process.env.TF4_WORKER_EXECUTOR ? "/tmp/tf4-worker-ready" : undefined;
if (readiness) await rm(readiness, { force: true });
await runtime.launchWorker(true);
const watch = await startConfiguredAgentRunWatch();
if (readiness) await writeFile(readiness, "");
const shutdown = () => {
  void (async () => {
    if (readiness) await rm(readiness, { force: true });
    await watch?.stop();
    await runtime.shutdown();
    await closeSharedBus();
  })();
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
