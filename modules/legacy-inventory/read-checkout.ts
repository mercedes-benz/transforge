// Reads supported tracked files from a legacy checkout.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { extractLegacyInventory, type InventoryOptions, type Source } from "./index.ts";

/** Reads and inventories supported files tracked in a legacy checkout. */
export async function readLegacyInventory(root: string, options: InventoryOptions) {
  const checkout = await realpath(root);
  const { stdout } = await promisify(execFile)("git", ["-C", checkout, "ls-files", "-z"], { maxBuffer: 16 * 1024 * 1024 });
  const files = [...new Set(stdout.split("\0").filter(Boolean).sort())];
  const sources: Source[] = [];
  const exchange = options.fileExchangePaths && new RegExp(options.fileExchangePaths.source, options.fileExchangePaths.flags.replace(/[gy]/g, ""));
  for (const file of files) {
    if (!/\.(?:java|jsp|jspx|xml|properties|props|cron|sh|bat|cmd)$/i.test(file) &&
      !/(?:^|\/)crontab$/i.test(file) && !exchange?.test(file)) continue;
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
  return extractLegacyInventory(sources, options, files);
}
