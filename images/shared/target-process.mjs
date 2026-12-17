// Implements target process.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { dirs } from "./contract.mjs";

const inherited = ["PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR"];
/** Defines target Env. */
export const targetEnv = (source = process.env) => Object.fromEntries(inherited.flatMap(key => source[key] === undefined ? [] : [[key, source[key]]]));
/** Defines target Url. */
export const targetUrl = spec => `http://127.0.0.1:${spec.serve.port}${spec.entry}`;

/** Start Target. */
export function startTarget(spec, { cwd = "/tmp/build", input = `${dirs.input}/build`, salvaged = `${dirs.input}/salvaged`, stdio = "ignore" } = {}) {
  rmSync(cwd, { recursive: true, force: true });
  cpSync(input, cwd, { recursive: true });
  if (existsSync(salvaged)) cpSync(salvaged, path.join(cwd, "salvaged"), { recursive: true });
  const env = targetEnv();
  const build = spawnSync(spec.build.cmd, spec.build.args, { cwd, env, encoding: "utf8", timeout: 120_000 });
  if (build.status !== 0) throw new Error(`Build failed (exit ${build.status}): ${(build.stderr || build.stdout || build.error?.message || "").slice(-1500)}`);
  return spawn(spec.serve.cmd, spec.serve.args, { cwd, stdio, env: { ...env, PORT: String(spec.serve.port) } });
}
