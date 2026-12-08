// Implements module lines.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { withinScopes } from "../engine/fsutil.ts";

const moduleExtension = /\.[cm]?[jt]sx?$/i;

/** Check Module Lines. */
export async function checkModuleLines(target: string, scopes: string[], limit: number): Promise<string[]> {
  const root = await realpath(target);
  const entries = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root, encoding: "utf8", maxBuffer: 64_000_000,
  });
  const problems: string[] = [];
  for (const file of [...new Set(entries.split("\0"))].sort()) {
    if (!moduleExtension.test(file) || !withinScopes(file, scopes)) continue;
    const candidate = await realpath(path.join(root, file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!candidate) continue;
    if (!candidate.startsWith(root + path.sep) || !(await stat(candidate)).isFile()) {
      problems.push(`${file} must resolve to a regular module in the target.`);
      continue;
    }
    const source = await readFile(candidate, "utf8");
    const lines = source ? source.replace(/(?:\r\n|\r|\n)$/, "").split(/\r\n|\r|\n/).length : 0;
    if (lines > limit) problems.push(`${file} has ${lines} lines (maximum ${limit}); split it by subsystem.`);
  }
  return problems;
}
