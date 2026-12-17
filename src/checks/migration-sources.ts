// Lists the committed Flyway migrations of a candidate revision.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { BackendTarget } from "../playbook/target-stack.ts";

const run = promisify(execFile);
/** Defines the repository-relative Flyway migration directory. */
export const migrateDir = "backend/src/main/resources/db/migration";

/** Runs git in the candidate checkout and returns raw output. */
export async function gitOutput(root: string, ...args: string[]) {
  return (await run("git", args, { cwd: root, encoding: "buffer", maxBuffer: 16_000_000, timeout: 15_000 })).stdout;
}

/** Leads every message about a candidate that breaks the Flyway migration contract. */
export const migrationContractMessage = "Expected unique, committed versioned SQL migrations at the Flyway migration path.";

/** Reports that a candidate's committed migrations are missing or malformed. */
export class MigrationContractError extends Error {
  constructor(none: boolean, dir = migrateDir) {
    super(`${migrationContractMessage} ${none ? `Found no committed versioned migrations (V<version>__<description>.sql) under ${dir}.` :
      "Versions must be unique, every file must be named V<version>__<description>.sql, and at most 1000 are supported."}`);
    this.name = "MigrationContractError";
  }
}

/** Returns whether the candidate backend declares a database dependency that needs migrated tables. */
export async function backendHasDatasource(root: string, revision: string, backend: BackendTarget = "spring-boot") {
  const aspnet = backend === "aspnet-core";
  const manifest = await gitOutput(root, "show", `${revision}:backend/${aspnet ? "Backend.csproj" : "pom.xml"}`).then(output => output.toString(), () => "");
  return (aspnet ? /Npgsql|EntityFramework|Flyway/i : /postgresql|spring-boot-starter-(?:data-)?(?:jpa|jdbc)|flyway/i).test(manifest);
}

/** Returns unique, committed versioned SQL migrations at a revision. */
export async function migrationFiles(root: string, revision: string, dir = migrateDir) {
  const entries = (await gitOutput(root, "ls-tree", "-rz", revision, "--", dir)).toString().split("\0").filter(Boolean);
  const pattern = new RegExp(`^100(?:644|755) blob [a-f0-9]{40}\\t(${dir}/V([0-9]+(?:[_.][0-9]+)*)__[-\\w]+\\.sql)$`);
  const files = entries.map(entry => pattern.exec(entry)).map(match => match && { file: match[1]!, version: match[2]!.replaceAll("_", ".") });
  if (!files.length || files.length > 1000 || files.some(file => !file) || new Set(files.map(file => file!.version)).size !== files.length)
    throw new MigrationContractError(!files.length, dir);
  return files as { file: string; version: string }[];
}

/** Orders migrations by Flyway version and reads their committed SQL. */
export async function migrationScripts(root: string, revision: string, dir = migrateDir) {
  const compare = (a: string, b: string) => {
    const left = a.split(".").map(Number), right = b.split(".").map(Number);
    for (let index = 0; index < Math.max(left.length, right.length); index++)
      if ((left[index] ?? 0) !== (right[index] ?? 0)) return (left[index] ?? 0) - (right[index] ?? 0);
    return 0;
  };
  const ordered = (await migrationFiles(root, revision, dir)).sort((a, b) => compare(a.version, b.version));
  return Promise.all(ordered.map(async ({ file, version }) => ({ name: file.split("/").at(-1)!, version,
    sql: (await gitOutput(root, "show", `${revision}:${file}`)).toString("utf8") })));
}

/** Reads the backend that the run's frozen entry-point contract was planned for. */
export async function frozenBackend(runDir: string): Promise<BackendTarget> {
  const contract = await readFile(path.join(runDir, "inventory", "entry-points.json"), "utf8").then(JSON.parse, () => undefined) as { backend?: unknown } | undefined;
  return contract?.backend === "aspnet-core" ? "aspnet-core" : "spring-boot";
}
