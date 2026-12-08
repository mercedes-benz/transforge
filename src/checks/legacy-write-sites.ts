// Implements legacy write sites.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { mkdtemp, realpath, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const runner = fileURLToPath(new URL("./java/WriteSites.java", import.meta.url));
const sourceAdapter = fileURLToPath(new URL("./java/WriteSiteSource.java", import.meta.url));
const kind = z.enum(["peer-call", "jdbc-candidate", "orm-candidate"]);
const ordinal = z.string().regex(/^\d+$/).transform(Number);
const siteRow = z.tuple([kind, ordinal, ordinal, ordinal, z.string().regex(/^[A-Za-z]+$/)]);
const failedRow = z.tuple([z.literal("failure"), ordinal]);
const argumentRow = z.tuple([z.literal("sql-argument"), ordinal, ordinal, ordinal, ordinal, ordinal,
  z.enum(["literal", "review"])]);
const peerRow = z.tuple([z.enum(["peer-table", "peer-parent", "peer-receiver", "peer-target"]), ordinal, ordinal, ordinal,
  z.string().regex(/^[\w.$]+(?::[\w.$]+)?$/)]);
const constantRow = z.tuple([z.literal("sql-constant"), ordinal, ordinal, ordinal, z.string().max(44_000)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)]);

/** Returns legacy Java Write Sites. */
export async function legacyJavaWriteSites(root: string, paths: readonly string[]) {
  const checkout = await realpath(root);
  const files = [...new Set(paths)].sort();
  const skipped: { path: string; reason: string }[] = [];
  const readable: string[] = [];
  for (const relative of files) {
    const file = path.resolve(checkout, relative);
    if (path.isAbsolute(relative) || !file.startsWith(checkout + path.sep) || /[\r\n\\]/.test(relative) ||
        await realpath(file).catch(() => undefined) !== file || !(await stat(file)).isFile() || (await stat(file)).size > 8_388_608) {
      skipped.push({ path: relative, reason: "Unsupported Java source file." });
    } else readable.push(relative);
  }
  const output = readable.length ? await runWriteSiteParser(checkout, readable) : "";

  const sites = [];
  const sqlArguments = [];
  const peerReferences = [];
  const sqlConstants = [];
  for (const line of output.split("\n").filter(Boolean)) {
    const constant = constantRow.safeParse(line.split("\t"));
    if (constant.success) {
      const [, index, row, column, encoded] = constant.data;
      const path = readable[index];
      if (!path || row < 1 || column < 1) throw new Error("Invalid constant SQL citation.");
      sqlConstants.push({ path, line: row, column, sql: Buffer.from(encoded, "base64").toString("utf8") });
      continue;
    }
    const peer = peerRow.safeParse(line.split("\t"));
    if (peer.success) {
      const [kind, index, row, column, value] = peer.data;
      const path = readable[index];
      if (!path || row < 1 || column < 1) throw new Error("Invalid Torque peer citation.");
      peerReferences.push({ kind, path, line: row, column, value });
      continue;
    }
    const argument = argumentRow.safeParse(line.split("\t"));
    if (argument.success) {
      const [, index, row, column, sqlLine, sqlColumn, status] = argument.data;
      const path = readable[index];
      if (!path || [row, column, sqlLine, sqlColumn].some(value => value < 1)) throw new Error("Invalid JDBC argument citation.");
      sqlArguments.push({ path, line: row, column, sqlLine, sqlColumn, status });
      continue;
    }
    const failed = failedRow.safeParse(line.split("\t"));
    if (failed.success) {
      const file = readable[failed.data[1]];
      if (!file) throw new Error("Invalid write-site diagnostic.");
      skipped.push({ path: file, reason: "Java syntax could not be fully parsed." });
      continue;
    }
    const [kind, index, row, column, operation] = siteRow.parse(line.split("\t"));
    const file = readable[index];
    if (!file || row < 1 || column < 1) throw new Error("Invalid write-site citation.");
    sites.push({ kind, operation, path: file, line: row, column });
  }
  return { files: files.length, sites, skipped, sqlArguments, peerReferences, sqlConstants };
}

async function runWriteSiteParser(checkout: string, readable: string[]) {
  const dir = await mkdtemp(path.join(tmpdir(), "tf4-write-sites-"));
  try {
    const [main, source] = await Promise.all([readFile(runner, "utf8"), readFile(sourceAdapter, "utf8")]);
    const entry = path.join(dir, "WriteSites.java");
    await writeFile(entry, main + source.slice(source.indexOf("record WriteSiteSource")), { mode: 0o600 });
    return await new Promise<string>((resolve, reject) => {
      const child = execFile("java", ["--source", "17", entry],
        { cwd: checkout, env: { PATH: process.env.PATH }, timeout: 60_000, maxBuffer: 8_000_000 },
        (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin?.on("error", reject);
      child.stdin?.end(readable.join("\n") + "\n");
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
