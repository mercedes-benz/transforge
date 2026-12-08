// Stages an AgentRun's input and workspace on POSIX storage and exports its artifacts.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import { spawnSync } from "node:child_process";
import console from "node:console";
import { cpSync, existsSync, mkdirSync, renameSync } from "node:fs";
import process from "node:process";

const runtimes = new Map([
  ["fake", "fake"], ["codex", "codex"], ["embedding", "embedding"],
  ["legacy-browser", "controller"], ["controller-browser", "controller"], ["validator-browser", "validator"],
  ["signin-vision", "signin-vision"], ["claude-code", "claude"],
]);
function run(executable, args) {
  const child = spawnSync(executable, args, { stdio: "inherit" });
  if (child.error || child.signal) throw new Error("Agent workspace command did not complete.");
  return child.status ?? 1;
}

function tar(args) {
  if (run("tar", args) !== 0) throw new Error("Agent workspace archive operation failed.");
}

try {
  if (process.argv[2] === "stage") {
    mkdirSync("/work/input", { recursive: true });
    mkdirSync("/work/output", { recursive: true });
    mkdirSync("/work/workspace", { recursive: true });
    cpSync("/transfer/input", "/work/input", { recursive: true, verbatimSymlinks: true });
    if (existsSync("/transfer/workspace.tar"))
      tar(["-xf", "/transfer/workspace.tar", "--no-same-owner", "--no-same-permissions", "-C", "/work/workspace"]);
  } else {
    const entry = runtimes.get(process.env.TF4_RUNTIME);
    if (!entry) throw new Error("Agent runtime has no AKS entry point.");
    const status = run(process.execPath, ["/opt/agent/" + entry + ".mjs"]);
    if (existsSync("/transfer/workspace.tar")) {
      tar(["-cf", "/transfer/workspace.next.tar", "--exclude=.git", "--exclude=node_modules", "-C", "/work/workspace", "."]);
      renameSync("/transfer/workspace.next.tar", "/transfer/workspace.result.tar");
    }
    if (process.argv[2] !== "live-output")
      cpSync("/work/output", "/transfer/output", { recursive: true, verbatimSymlinks: true });
    process.exitCode = status;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
