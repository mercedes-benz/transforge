// Implements sensitive logging.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const runner = fileURLToPath(new URL("./java/SensitiveLogging.java", import.meta.url));
const ordinal = z.string().regex(/^[1-9]\d{0,6}$/).transform(Number);
const result = z.tuple([ordinal, ordinal, z.enum(["session identifier", "credential", "request parameter value"])]);

/** Scan Sensitive Logging. */
export async function scanSensitiveLogging(cwd: string, sources: readonly string[]) {
  if (!sources.length) return [];
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile("java", ["--source", "17", runner], {
      cwd, encoding: "utf8", env: { PATH: process.env.PATH }, timeout: 90_000, maxBuffer: 2_000_000,
    }, (error, output) => error ? reject(new Error("Java logging scan failed.")) : resolve(output));
    child.stdin?.on("error", () => reject(new Error("Java logging scan input failed.")));
    child.stdin?.end(sources.map(source => Buffer.from(source).toString("base64")).join("\n") + "\n");
  });
  return [...new Set(stdout.trim().split("\n").filter(Boolean))].map(row => {
    const [index, line, category] = result.parse(row.split("\t"));
    if (index > sources.length) throw new Error("Invalid Java logging scan file index.");
    return { index: index - 1, line, category };
  });
}
