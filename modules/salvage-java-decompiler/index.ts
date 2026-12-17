// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const exec = promisify(execFile);
const sha256 = async (file: string) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

/** Returns decompile Java. */
export async function decompileJava(input: { java: string; vineflower: string; digest: string; artifacts: string[]; output: string; includeJars?: string[] }) {
  if (!input.artifacts.length || !/^[a-f0-9]{64}$/.test(input.digest) || await sha256(input.vineflower) !== input.digest)
    throw new Error("Decompilation requires artifacts and a verified Vineflower JAR.");
  await mkdir(input.output, { recursive: true });
  const results = [];
  for (const artifact of input.artifacts) {
    const ext = path.extname(artifact);
    if (![".jar", ".omod"].includes(ext)) throw new Error("Decompilation accepts .jar and .omod archives.");
    const hash = await sha256(artifact);
    const output = await mkdtemp(path.join(path.resolve(input.output), `${path.basename(artifact, ext)}-`));
    const sources = path.join(output, "sources");
    await mkdir(sources);
    if (ext === ".jar") {
      await exec(input.java, ["-Xmx768m", "-jar", path.resolve(input.vineflower), "--folder", "--log-level=error", path.resolve(artifact), sources],
        { timeout: 240_000, maxBuffer: 2_000_000 });
    } else {
      const { stdout } = await exec("unzip", ["-Z1", path.resolve(artifact)], { timeout: 30_000, maxBuffer: 2_000_000 });
      const jars = stdout.split("\n").filter(name => /^(?:lib\/)?[A-Za-z0-9_.-]+\.jar$/.test(name) &&
        (!input.includeJars || input.includeJars.includes(name)));
      if (!jars.length) throw new Error("The module has no supported nested JAR entries.");
      for (const [index, entry] of jars.entries()) {
        const { stdout: bytes } = await exec("unzip", ["-p", path.resolve(artifact), entry], { encoding: "buffer", timeout: 30_000, maxBuffer: 64_000_000 });
        const jar = path.join(output, `${index}.jar`);
        const destination = path.join(sources, String(index));
        await writeFile(jar, bytes);
        await mkdir(destination);
        await exec(input.java, ["-Xmx768m", "-jar", path.resolve(input.vineflower), "--folder", "--log-level=error", jar, destination],
          { timeout: 240_000, maxBuffer: 2_000_000 });
      }
    }
    results.push({ artifact: path.basename(artifact), sha256: hash, sources });
  }
  return results;
}

const liquibaseChange = z.strictObject({
  id: z.string(), author: z.string(), op: z.string(), file: z.string(),
  attributes: z.record(z.string(), z.string()),
  columns: z.array(z.record(z.string(), z.string())),
});
export const liquibaseReport = z.strictObject({
  changes: z.array(liquibaseChange),
  files: z.array(z.strictObject({ file: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
  unsupported: z.array(z.strictObject({ file: z.string(), change: z.string().nullable(), operation: z.string(), reason: z.string() })),
});

/** Extract Liquibase. */
export async function analyzeLiquibaseChanges(root: string, entry: string) {
  const helper = fileURLToPath(new URL("./liquibase.py", import.meta.url));
  const { stdout } = await exec("python3", [helper, path.resolve(root), entry], { timeout: 30_000, maxBuffer: 12_000_000 });
  return liquibaseReport.parse(JSON.parse(stdout));
}

export async function extractLiquibase(root: string, entry: string) {
  return (await analyzeLiquibaseChanges(root, entry)).changes;
}
