// Statically checks that a candidate's npm lockfile can be installed from the offline registry cache.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BuildDiagnostic } from "./build-diagnostics.ts";

const run = promisify(execFile);
const file = "web/package-lock.json";
const limit = 20;
const registry = "https://registry.npmjs.org/";
type Dependencies = Record<string, string>;
type Entry = { version?: string; resolved?: string; link?: boolean };
const dependencyMap = (value: unknown): Dependencies => value && typeof value === "object" ? value as Dependencies : {};

/** Describes lockfile problems that stop an offline `npm ci`; pure so it can be tested without git. */
export function lockfileDiagnostics(lockText: string | undefined, packageText: string | undefined): BuildDiagnostic[] {
  const problem = (message: string): BuildDiagnostic => ({ file, message });
  if (lockText === undefined) return [problem(`${file} is missing from the candidate commit; commit the lockfile generated for web/package.json.`)];
  let lock: { lockfileVersion?: unknown; packages?: Record<string, Entry> };
  try { lock = JSON.parse(lockText); } catch { return [problem(`${file} is not valid JSON.`)]; }
  const result: BuildDiagnostic[] = [];
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3)
    result.push(problem(`${file} has lockfileVersion ${JSON.stringify(lock.lockfileVersion)}; use lockfileVersion 3.`));
  const packages = lock.packages && typeof lock.packages === "object" ? lock.packages : {};
  let manifest: { dependencies?: unknown; devDependencies?: unknown } = {};
  try { manifest = packageText ? JSON.parse(packageText) : {}; } catch { result.push(problem("web/package.json is not valid JSON.")); }
  const declared = { ...dependencyMap(manifest.dependencies), ...dependencyMap(manifest.devDependencies) };
  const root = packages[""] as { dependencies?: unknown; devDependencies?: unknown } | undefined;
  const locked = { ...dependencyMap(root?.dependencies), ...dependencyMap(root?.devDependencies) };
  const mismatched = [...new Set([...Object.keys(declared), ...Object.keys(locked)])].sort()
    .filter(name => declared[name] !== locked[name]);
  for (const name of mismatched.slice(0, limit)) result.push(problem(`web/package.json declares ${name}@${declared[name] ?? "(none)"} ` +
    `but the lockfile root lists ${locked[name] ?? "(none)"}; regenerate ${file} from web/package.json.`));
  const offenders: BuildDiagnostic[] = [];
  for (const [key, entry] of Object.entries(packages)) {
    if (!key.includes("node_modules/") || entry.link) continue;
    const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    if (!entry.version) { offenders.push(problem(`${key} has no "version".`)); continue; }
    const expected = `${registry}${name}/-/${name.split("/").at(-1)}-${entry.version}.tgz`;
    if (entry.resolved === undefined) offenders.push(problem(`${key}@${entry.version} has no "resolved" URL; set it to ${expected}`));
    else if (entry.resolved !== expected) offenders.push(problem(`${key}@${entry.version} has ${entry.resolved.startsWith(registry) ?
      `resolved "${entry.resolved.slice(0, 200)}"` : "a resolved URL outside the npm registry"}; set it to ${expected}`));
  }
  result.push(...offenders.slice(0, limit));
  if (offenders.length > limit) result.push(problem(`${offenders.length - limit} more packages in ${file} have the same kind of problem.`));
  return result;
}

/** Reads the committed lockfile and manifest at a revision and reports offline-install problems. */
export async function checkNpmLockfile(root: string, commit: string) {
  const show = (name: string) => run("git", ["show", `${commit}:${name}`], { cwd: root, maxBuffer: 32_000_000, timeout: 15_000 })
    .then(output => output.stdout, () => undefined);
  const [lock, manifest] = await Promise.all([show(file), show("web/package.json")]);
  return lockfileDiagnostics(lock, manifest);
}

/** Returns a sanitized tail of npm's own error lines as one diagnostic on the lockfile. */
export function npmErrorDiagnostics(log: string): BuildDiagnostic[] {
  const ansi = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");
  const lines = log.replace(ansi, "").split("\n").map(line => line.trim()).filter(line => /^npm (?:error|ERR!)\s/.test(line))
    .filter(line => !/\b(?:password|passwd|secret|token|credential|authorization|_auth\w*|api[-_]?key)\b/i.test(line))
    .map(line => Array.from(line.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1"), char =>
      char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char).join("").slice(0, 240));
  return lines.length ? [{ file, message: `npm install reported: ${lines.slice(-15).join(" | ")}` }] : [];
}
