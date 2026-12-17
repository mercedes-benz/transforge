// Implements fake.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { enforceContextManifest } from "./context-manifest.mjs";
import { dirs, readTask, writeOutputs } from "./contract.mjs";

enforceContextManifest("fake", { model: () => "fake" });
const startedAt = new Date().toISOString();
const task = readTask();
let summary = `fake runtime handled ${task.kind}`;
const script = `${dirs.input}/fake-script.mjs`;
if (existsSync(script)) summary = String(await (await import(pathToFileURL(script).href)).default({ task, workspace: dirs.workspace, output: dirs.output }) ?? summary);
writeOutputs({ status: "completed", summary, receipt: { runtime: "fake", model: "fake", usage: { input: 100, cached: 0, output: 0 }, startedAt, finishedAt: new Date().toISOString() } });
