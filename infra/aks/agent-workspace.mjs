// Stages an AgentRun's input and workspace on POSIX storage and exports its artifacts.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout } from "node:timers/promises";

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

function writers() {
  return readdirSync("/proc").filter(name => /^[1-9][0-9]*$/.test(name) && name !== "1").flatMap(name => {
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
      return state === "Z" || state === "X" ? [] : [Number(name)];
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ESRCH") return [];
      throw error;
    }
  });
}

function signal(pid, name) {
  try { process.kill(pid, name); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
}

async function drain(graceMs) {
  const start = performance.now();
  let empty = false;
  while (performance.now() - start < 5000) {
    const live = writers();
    if (empty && !live.length) return;
    empty = !live.length;
    const name = performance.now() - start < graceMs ? "SIGTERM" : "SIGKILL";
    for (const pid of live) signal(pid, name);
    await setTimeout(50);
  }
  throw new Error("Agent workspace writers did not stop.");
}

async function runAgent(entry) {
  if (process.pid !== 1) throw new Error("Agent workspace supervisor requires its own PID namespace.");
  let interrupted = false;
  const { promise: stopping, resolve: stop } = Promise.withResolvers();
  const interrupt = () => { interrupted = true; stop(143); };
  process.on("SIGTERM", interrupt);
  try {
    const proxy = entry === "codex" && process.env.TF4_CODEX_HTTPS_PROXY;
    const noProxy = "localhost,127.0.0.1,::1";
    const env = proxy ? { ...process.env, HTTPS_PROXY: proxy, https_proxy: proxy,
      NO_PROXY: noProxy, no_proxy: noProxy, NODE_USE_ENV_PROXY: "1" } : process.env;
    const child = spawn(process.execPath, ["/opt/agent/" + entry + ".mjs"], { stdio: "inherit", env });
    const exited = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (status, signal) => resolve(status ?? (signal ? 143 : 1)));
    });
    const status = await Promise.race([exited, stopping]);
    await drain(interrupted ? 1000 : 0);
    await exited;
    if (existsSync("/transfer/workspace.tar")) {
      tar(["-cf", "/transfer/workspace.next.tar", "--exclude=.git", "--exclude=node_modules", "-C", "/work/workspace", "."]);
      renameSync("/transfer/workspace.next.tar", "/transfer/workspace.result.tar");
    }
    if (process.argv[2] !== "live-output")
      cpSync("/work/output", "/transfer/output", { recursive: true, verbatimSymlinks: true });
    return interrupted ? 143 : status;
  } finally {
    process.off("SIGTERM", interrupt);
  }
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
    process.exitCode = await runAgent(entry);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
