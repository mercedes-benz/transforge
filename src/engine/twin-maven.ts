// Implements twin maven.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { executionPolicy } from "../config/env.ts";

const exec = promisify(execFile);
const image = "maven@sha256:c3c9d3ac4ce8431a3995c0318b8d390f448e693dd4fabc16e9b68d2e1f3d7b46";
const repo = "/maven-cache";
const backoff = [2000, 4000];
const localProxy = "http://maven-proxy:8080/";

/** Returns maven Cache. */
export async function mavenCache(root: string, seed: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const cache = path.join(await realpath(root), "repository");
  async function ready() {
    const entry = await lstat(cache).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (entry && !entry.isDirectory()) throw new Error("Maven cache is not a directory.");
    return Boolean(entry);
  }
  if (await ready()) return cache;
  const prepared = await mkdtemp(path.join(path.dirname(cache), "seed-"));
  try {
    const seedRoot = await realpath(seed).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (seedRoot) await cp(seedRoot, prepared, { recursive: true, filter: async file =>
      !file.endsWith(".lastUpdated") && !(await lstat(file)).isSymbolicLink() });
    try { await rename(prepared, cache); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "") || !(await ready())) throw error;
    }
    return cache;
  } finally { await rm(prepared, { recursive: true, force: true }); }
}

/** Returns mirror Settings. */
export function mirrorSettings(url: string, id = "tf4-mirror") {
  const mirror = URL.parse(url);
  if (!mirror || (mirror.protocol !== "https:" && url !== localProxy) || mirror.username || mirror.password || mirror.search || mirror.hash ||
      !/^\/[a-zA-Z0-9._/~%-]*$/.test(mirror.pathname))
    throw new Error("Maven mirror must be a credential-free HTTPS repository URL.");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(id) || id === "central")
    throw new Error("Invalid Maven mirror ID.");
  return `<settings><mirrors><mirror><id>${id}</id><mirrorOf>${url === localProxy ? "*" : "central"}</mirrorOf><url>${mirror.href}</url></mirror></mirrors></settings>\n`;
}

/** Retry Maven. */
export async function retryMaven(action: (refresh: boolean) => Promise<unknown>,
  wait: (ms: number) => Promise<unknown> = setTimeout) {
  const { mavenRetries } = executionPolicy().limits;
  for (let attempt = 0; ; attempt++) {
    try {
      await action(attempt > 0);
      return { passed: true as const, attempts: attempt + 1 };
    } catch (error) {
      const failure = error as { code?: unknown; killed?: boolean; stdout?: string; stderr?: string };
      const httpStatus = `${failure.stdout ?? ""}\n${failure.stderr ?? ""}`.match(
        /(?:could not transfer artifact|failed to transfer).*?\bstatus(?: code)?[: ]+\s*(429|5\d{2})\b/i)?.[1];
      const delay = attempt < mavenRetries ? backoff[attempt] : undefined;
      if (httpStatus && delay !== undefined) {
        await wait(delay);
        continue;
      }
      return { passed: false as const, attempts: attempt + 1,
        failure: httpStatus ? `dependency repository HTTP ${httpStatus}` : failure.killed ? "timed out" :
          `command failed (${typeof failure.code === "number" ? failure.code : "unknown exit"})` };
    }
  }
}

/** Run Twin Maven. */
export async function runTwinMaven(workspace: string, directory: string, args: string[]) {
  const home = homedir();
  const cache = await mavenCache(process.env.TF4_MAVEN_CACHE_DIR || path.join(home, ".cache", "tf4", "maven"),
    path.join(home, ".m2", "repository"));
  const offlineMirror = process.env.TF4_MAVEN_OFFLINE_MIRROR_ID;
  const settings = offlineMirror ? mirrorSettings("https://repo.maven.apache.org/maven2", offlineMirror) :
    mirrorSettings(localProxy);
  const config = await mkdtemp(path.join(path.dirname(cache), "settings-"));
  try {
    await writeFile(path.join(config, "settings.xml"), settings, { mode: 0o600 });
    const user = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
    return await retryMaven(refresh => exec("docker", ["run", "--rm", "--pull=never",
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user", user,
      "--network", offlineMirror ? "none" : "tf4-maven",
      "--mount", `type=bind,source=${workspace},target=/workspace`,
      "--mount", `type=bind,source=${cache},target=${repo}`,
      "--mount", `type=bind,source=${path.join(config, "settings.xml")},target=/maven-settings.xml,readonly`,
      "--workdir", path.posix.join("/workspace", directory), "--env", "HOME=/tmp",
      "--entrypoint", "mvn", image, "-B", "-Duser.home=/tmp", `-Dmaven.repo.local=${repo}`,
      "-s", "/maven-settings.xml", ...(offlineMirror ? ["-o"] : refresh ? ["-U"] : []), ...args],
    { timeout: 600_000, maxBuffer: 4_000_000 }));
  } finally { await rm(config, { recursive: true, force: true }); }
}
