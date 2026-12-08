// Implements legacy architecture.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { parseAllDocuments } from "yaml";
import { git } from "../engine/fsutil.ts";
import type { ArchitectureContract } from "../project/architecture.ts";
import { scanSensitiveLogging } from "./sensitive-logging.ts";
import type { EnterpriseBuild } from "./verify-image-builder.ts";

const noise = /"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;
const imports = /\bimport\s+(?:static\s+)?([\w.$]+(?:\.\*)?)\s*;/g;
const isValue = (value: unknown) => typeof value === "string" && /^\$\{[A-Z][A-Z0-9_]*\}$/.test(value.trim());
const dependencyParts = (name: string) => name.toLowerCase().split(/[./]/);
/** Defines dependency Matches. */
export const dependencyMatches = (name: string, banned: string) => name.toLowerCase() === banned ||
  dependencyParts(name).some(part => part === banned || part.startsWith(`${banned}-`));

function externalizedKeys(file: string, content: string) {
  if (file.endsWith(".properties")) return content.split(/\r?\n/).flatMap(line => {
    const match = /^\s*([a-z][\w.-]*)\s*[:=]\s*(.*?)\s*$/.exec(line);
    return match && isValue(match[2]) ? [match[1]!] : [];
  });
  const found = new Set<string>();
  const visit = (item: unknown, prefix: string, depth: number) => {
    if (depth > 24) throw new Error("Unsupported architecture configuration nesting.");
    if (isValue(item)) found.add(prefix);
    else if (item && typeof item === "object" && !Array.isArray(item))
      for (const [key, value] of Object.entries(item)) visit(value, prefix ? `${prefix}.${key}` : key, depth + 1);
  };
  for (const document of parseAllDocuments(content)) {
    if (document.errors.length) throw new Error("Architecture configuration contains invalid YAML.");
    visit(document.toJS({ maxAliasCount: 0 }), "", 0);
  }
  return [...found];
}

/** Verify Legacy Architecture. */
export async function verifyLegacyArchitecture(targetDir: string, contract?: ArchitectureContract, build?: EnterpriseBuild) {
  if (!contract || !build?.passed) return { passed: false, patchable: false,
    failures: [!contract ? "Project architecture contract is missing." : "Architecture requires a resolved dependency scan."] };
  try {
    const javaImports = new Map<string, string>(), usedImports = new Map<string, string>(), configKeys = new Map<string, string>();
    const javaSources: { file: string; contents: string }[] = [];
    const files = git(targetDir, ["ls-files", "-z", "--", "backend/src/main"]).split("\0").filter(file =>
      /^backend\/src\/main\/java\/.+\.java$/.test(file) || /^backend\/src\/main\/resources\/application(?:-[\w-]+)?\.(?:properties|ya?ml)$/.test(file));
    for (const file of files) {
      const full = path.resolve(targetDir, file);
      if (!full.startsWith(targetDir + path.sep) || await realpath(full) !== full) throw new Error("Invalid architecture source.");
      const info = await stat(full);
      if (!info.isFile() || info.size > 1_000_000) throw new Error("Invalid architecture source.");
      const contents = await readFile(full, "utf8");
      if (file.endsWith(".java")) {
        javaSources.push({ file, contents });
        const code = contents.replace(noise, value => value.replace(/[^\r\n]/g, " "));
        const body = new Set(code.replace(imports, "").match(/[\w$]+/g));
        for (const match of code.matchAll(imports)) {
          const name = match[1]!;
          const citation = `${file}:${code.slice(0, match.index).split("\n").length}`;
          javaImports.set(name, citation);
          if (body.has(name.split(".").at(-1)!)) usedImports.set(name, citation);
        }
      } else for (const key of externalizedKeys(file, contents)) configKeys.set(key, file);
    }
    const failures = [];
    for (const { index, line, category } of await scanSensitiveLogging(targetDir, javaSources.map(source => source.contents)))
      failures.push(`Architecture forbids logging a ${category} at ${javaSources[index]!.file}:${line}.`);
    for (const banned of contract.forbiddenLibraries.map(name => name.toLowerCase())) {
      const found = build.dependencies.find(name => dependencyMatches(name, banned));
      if (found) failures.push(`Architecture forbids resolved dependency ${found} (rule: ${banned}).`);
    }
    for (const banned of contract.forbiddenJavaImports) {
      for (const [name, citation] of javaImports)
        if (name === banned || name.startsWith(banned + "."))
          failures.push(`Architecture forbids Java import ${name} at ${citation}.`);
    }
    const available = new Set(build.dependencies.map(name => name.toLowerCase()));
    for (const row of contract.requirements) {
      for (const name of row.dependencies) if (!available.has(name.toLowerCase()))
        failures.push(`Architecture ${row.id} requires resolved dependency ${name}.`);
      for (const name of row.javaImports) if (!usedImports.has(name))
        failures.push(`Architecture ${row.id} requires a used Java import ${name}.`);
      for (const name of row.configKeys) if (!configKeys.has(name))
        failures.push(`Architecture ${row.id} requires externalized configuration ${name}: declare it in Spring application configuration as a standalone environment placeholder (e.g. \${EXAMPLE_SETTING}), without a fallback or literal value.`);
    }
    const evidence = contract.requirements.map(row => ({ id: row.id,
      dependencies: row.dependencies.filter(name => available.has(name.toLowerCase())),
      javaImports: row.javaImports.flatMap(name => usedImports.has(name) ? [{ name, citation: usedImports.get(name)! }] : []),
      configKeys: row.configKeys.flatMap(key => configKeys.has(key) ? [{ key, path: configKeys.get(key)! }] : []),
    }));
    return { passed: failures.length === 0, patchable: failures.length > 0, failures, evidence };
  } catch { return { passed: false, patchable: false, failures: ["Architecture source or configuration could not be verified."] }; }
}
