// Collects using directives and externalized configuration from candidate ASP.NET Core sources.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { csOutline } from "../../modules/legacy-inventory/csharp-source.ts";
import { git } from "../engine/fsutil.ts";

const jsonNoise = /"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;

function emptyLeaves(content: string) {
  const keys: string[] = [];
  const visit = (item: unknown, prefix: string, depth: number) => {
    if (depth > 24) throw new Error("Unsupported architecture configuration nesting.");
    if (item === "" || item === null) keys.push(prefix);
    else if (item && typeof item === "object" && !Array.isArray(item))
      for (const [key, value] of Object.entries(item)) visit(value, prefix ? `${prefix}.${key}` : key, depth + 1);
  };
  visit(JSON.parse(content.replace(jsonNoise, token => token.startsWith("/") ? token.replace(/[^\r\n]/g, " ") : token)), "", 0);
  return keys;
}

/** Reads C# sources and appsettings files tracked by the candidate repository. */
export async function collectCSharpArchitecture(targetDir: string, required: readonly string[]) {
  const imports = new Map<string, string>(), used = new Map<string, string>(), configKeys = new Map<string, string>();
  const sources: { file: string; contents: string }[] = [];
  const configFiles: string[] = [];
  const files = git(targetDir, ["ls-files", "-z", "--", "backend/src", "backend/appsettings*.json"]).split("\0").filter(file =>
    /^backend\/src\/.+\.cs$/.test(file) || /^backend\/appsettings(?:\.[\w-]+)?\.json$/.test(file));
  for (const file of files) {
    const full = path.resolve(targetDir, file);
    if (!full.startsWith(targetDir + path.sep) || await realpath(full) !== full) throw new Error("Invalid architecture source.");
    const info = await stat(full);
    if (!info.isFile() || info.size > 1_000_000) throw new Error("Invalid architecture source.");
    const contents = await readFile(full, "utf8");
    if (file.endsWith(".json")) {
      configFiles.push(file);
      for (const key of emptyLeaves(contents)) configKeys.set(key.toLowerCase(), file);
      continue;
    }
    sources.push({ file, contents });
    const parsed = csOutline(contents);
    for (const { name, line } of parsed.usings) {
      imports.set(name, `${file}:${line}`);
      if (required.includes(name)) used.set(name, `${file}:${line}`);
    }
    const chains = new Map<string, number>();
    parsed.tokens.forEach((token, i) => {
      if (token.kind !== "id" || parsed.tokens[i - 1]?.text === ".") return;
      let chain = token.text, j = i;
      while (parsed.tokens[j + 1]?.text === "." && parsed.tokens[j + 2]?.kind === "id") { chain += "." + parsed.tokens[j + 2]!.text; j += 2; }
      if (!chains.has(chain)) chains.set(chain, token.line);
    });
    for (const name of required) if (!used.has(name)) for (const [chain, line] of chains)
      if (chain === name || chain.startsWith(name + ".")) { used.set(name, `${file}:${line}`); break; }
  }
  return { imports, used, configKeys, sources, configFiles };
}
