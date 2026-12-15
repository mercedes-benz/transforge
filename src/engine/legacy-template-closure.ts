// Follows template references from a screen's source files to the templates it renders.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

/** Playbook-owned description of how a legacy technology names and references templates. */
export type LayoutContext = { templateRoot: string; templateExtension: string; nameSeparator: string; references: string[] };

/** Returns the templates reachable from the starting files (which may be any source file), bounded in count and confined to the template root. */
export async function templateClosure(sourceRoot: string, starts: Iterable<string>, config: LayoutContext, maxFiles = 60) {
  const root = config.templateRoot.replace(/\/+$/, "");
  const inside = (file: string) => !file.split("/").includes("..") && file.startsWith(`${root}/`);
  const patterns = config.references.map(reference => new RegExp(reference, "g"));
  const found = new Set<string>(), read = new Set<string>();
  const base = path.resolve(sourceRoot);
  const queue = [...starts].filter(file => !file.split("/").includes("..") && !path.isAbsolute(file));
  while (queue.length && found.size < maxFiles && read.size < maxFiles * 4) {
    const file = queue.shift()!;
    if (read.has(file)) continue;
    read.add(file);
    const full = path.resolve(base, file);
    if (!full.startsWith(base + path.sep)) continue;
    const info = await lstat(full).catch(() => undefined);
    if (!info?.isFile() || info.size > 2_000_000) continue;
    if (inside(file)) found.add(file);
    const text = await readFile(full, "utf8").catch(() => "");
    for (const pattern of patterns) for (const match of text.matchAll(pattern)) {
      const name = match[1];
      if (!name || !(config.nameSeparator === "/" ? /^[\w./-]+$/ : /^[\w.-]+$/).test(name)) continue;
      const next = `${root}/${name.split(config.nameSeparator).join("/")}${config.templateExtension}`;
      if (inside(next) && !read.has(next)) queue.push(next);
    }
  }
  return [...found].sort();
}
