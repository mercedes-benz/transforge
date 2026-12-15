// Reads supported tracked files from a legacy checkout.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { extractLegacyInventory, type InventoryOptions, type LegacyInventory, type Source } from "./index.ts";
import { extractDotnetInventory } from "./dotnet-inventory.ts";
import { extractLaravelInventory } from "./laravel-inventory.ts";
import { extractSpringMvcInventory } from "./spring-mvc-inventory.ts";

/** Reads and inventories supported files tracked in a legacy checkout. */
export async function readLegacyInventory(root: string, options: InventoryOptions): Promise<LegacyInventory> {
  const checkout = await realpath(root);
  const { stdout } = await promisify(execFile)("git", ["-C", checkout, "ls-files", "-z"], { maxBuffer: 16 * 1024 * 1024 });
  const files = [...new Set(stdout.split("\0").filter(Boolean).sort())];
  const sources: Source[] = [];
  const exchange = options.fileExchangePaths && new RegExp(options.fileExchangePaths.source, options.fileExchangePaths.flags.replace(/[gy]/g, ""));
  for (const file of files) {
    const supported = options.adapter === "dotnet" ? /(?:\.(?:cs|cshtml|csproj|sln|svc|asax|config|xml|resx)|(?:^|\/)\.gitmodules)$/i.test(file) || exchange?.test(file) :
      options.adapter === "laravel" ? /(?:\.php|(?:^|\/)composer\.json)$/i.test(file) :
      options.adapter === "spring-mvc" ? /(?:\.(?:java|html|properties|sql)|(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?))$/i.test(file) :
      /\.(?:java|jsp|jspx|xml|properties|props|cron|sh|bat|cmd)$/i.test(file) || /(?:^|\/)crontab$/i.test(file) || exchange?.test(file);
    if (!supported) continue;
    const local = path.resolve(checkout, file);
    if (!local.startsWith(checkout + path.sep)) throw new Error("Source inventory path escaped the checkout.");
    const stat = await lstat(local);
    if (!stat.isFile()) continue;
    if (await realpath(local) !== local || stat.size > 8 * 1024 * 1024) throw new Error("Unsupported source inventory file.");
    const bytes = await readFile(local);
    try {
      sources.push({ path: file, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" });
    } catch {
      sources.push({ path: file, text: new TextDecoder("shift_jis").decode(bytes), encoding: "shift_jis" });
    }
  }
  if (options.adapter === "dotnet") return extractDotnetInventory(sources, files, { ...options, submodules: await submodules(checkout, sources) });
  if (options.adapter === "spring-mvc") return extractSpringMvcInventory(sources, files, { sqlDialect: options.sqlDialect });
  return options.adapter === "laravel" ? extractLaravelInventory(sources, files) : extractLegacyInventory(sources, options, files);
}

async function submodules(checkout: string, sources: readonly Source[]) {
  const text = sources.find(source => source.path === ".gitmodules")?.text ?? "";
  const declared = [...text.matchAll(/^\s*path\s*=\s*(\S.*?)\s*$/gm)].map(match => match[1]!);
  return Promise.all(declared.map(async submodule => {
    const local = path.resolve(checkout, submodule);
    const contained = !submodule.split(/[\\/]/).includes("..") && local.startsWith(checkout + path.sep);
    const initialized = contained && await lstat(path.join(local, ".git")).then(() => true, () => false);
    return { path: submodule, initialized };
  }));
}
