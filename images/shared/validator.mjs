// Implements validator.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
// validator-browser: the only pass/fail authority. Serves the build inside the container, runs the playbook's
// deterministic scenarios with agent-browser (allowed domains: the loopback build only) and writes a verdict.
import { mkdirSync, writeFileSync } from "node:fs";
import { contactSheet, lookAndFeel, validate } from "./browser-run.mjs";
import { dirs, readTask, writeOutputs } from "./contract.mjs";

const startedAt = new Date().toISOString();
const task = readTask();
const out = dirs.output;
mkdirSync(out, { recursive: true });
const verdict = task.kind === "contact-sheet" ? await contactSheet(out) :
  task.kind === "look-and-feel" ? await lookAndFeel(task, out).catch(() => ({ passed: false, failures: ["Visual reference unavailable."] })) :
    await validate(task, out);
writeOutputs({ status: "completed", summary: verdict.passed ? "passed" : ("failures" in verdict ? verdict.failures : ["failed"]).join(" ").slice(0, 1500), receipt: { runtime: "validator-browser", model: "none", usage: { input: 0, cached: 0, output: 0 }, startedAt, finishedAt: new Date().toISOString() } });
writeFileSync(`${out}/result.json`, JSON.stringify({ status: "completed", summary: verdict.passed ? "passed" : "failed", ...verdict }, null, 2));
process.exit(0);
