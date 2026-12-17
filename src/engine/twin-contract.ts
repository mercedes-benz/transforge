// Implements twin contract.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/** Defines twin Relative Path. */
export const twinRelativePath = z.string().regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
const role = z.string().regex(/^[a-z][a-zA-Z0-9]*$/).max(60);
const named = (value: z.ZodString) => z.record(role, value).refine(
  record => Object.keys(record).length > 0 && Object.values(record).length === new Set(Object.values(record)).size,
  "Contract names must be nonempty and distinct.",
);
/** Defines twin Runtime Contract. */
export const twinRuntimeContract = z.strictObject({
  configFile: twinRelativePath,
  environment: named(z.string().regex(/^[A-Z][A-Z0-9_]*$/).max(80)),
  migrationDirectory: twinRelativePath,
  tables: named(z.string().regex(/^[a-z][a-z0-9_]*$/).max(63)),
  browserDirectory: twinRelativePath,
  testIds: named(z.string().regex(/^[a-z][a-z0-9-]*$/).max(80)),
});
/** Describes twin Runtime Contract. */
export type TwinRuntimeContract = z.infer<typeof twinRuntimeContract>;

async function source(root: string, extension: RegExp): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return (await Promise.all(entries.map(entry => {
    const file = path.join(root, entry.name);
    return entry.isDirectory() ? source(file, extension) :
      entry.isFile() && extension.test(entry.name) ? readFile(file, "utf8").then(content => [content]) : [];
  }))).flat();
}

/** Check Twin Contract. */
export async function checkTwinContract(root: string, contract: TwinRuntimeContract) {
  const config = await readFile(path.join(root, contract.configFile), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const migrations = (await source(path.join(root, contract.migrationDirectory), /\.sql$/i))
    .map(sql => sql.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, ""));
  const browser = await source(path.join(root, contract.browserDirectory), /\.(?:[jt]sx?|html)$/i);
  const failures = [
    ...Object.values(contract.environment).filter(name =>
      !new RegExp(`\\$\\{${name}(?=[:}])`).test(config.replace(/^\s*#.*$/gm, "")))
      .map(name => `Missing environment binding ${name} in ${contract.configFile}.`),
    ...Object.values(contract.tables).filter(name =>
      !migrations.some(sql => new RegExp(`\\bCREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${name}(?=\\s*\\()`, "i").test(sql)))
      .map(name => `Missing CREATE TABLE ${name} in ${contract.migrationDirectory}.`),
    ...Object.values(contract.testIds).filter(name =>
      !browser.some(file => new RegExp(`\\bdata-testid\\s*=\\s*["']${name}["']`).test(file)))
      .map(name => `Missing literal data-testid="${name}" in ${contract.browserDirectory}.`),
  ];
  return { passed: failures.length === 0, failures };
}
