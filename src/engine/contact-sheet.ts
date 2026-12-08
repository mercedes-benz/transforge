// Implements contact sheet.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserBlocks } from "../blocks/browser.ts";
import type { SalvageSummary } from "./types.ts";

const pngsUnder = (root: string, relative = ""): string[] => {
  try {
    return readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? pngsUnder(root, path.join(relative, entry.name)) : entry.name.endsWith(".png") ? [path.join(relative, entry.name)] : []).sort();
  } catch { return []; }
};
const escapeHtml = (value: string) => value.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);

/** `contact-sheet.html` shows every decoded PNG; the validator block screenshots it into `contact-sheet.png`. */
export async function writeContactSheet(runDir: string, summary: SalvageSummary, categories: string[], blocks: BrowserBlocks) {
  const cells = categories.flatMap(id => pngsUnder(path.join(runDir, "salvaged", id)).map(name => `<figure style="margin:0;text-align:center;font-size:10px"><img src="salvaged/${id}/${name}" style="image-rendering:pixelated;max-width:96px;max-height:96px;background:#333"><figcaption>${escapeHtml(`${id}/${name}`)}</figcaption></figure>`));
  const counts = Object.entries(summary.counts).map(([id, value]) => `<li>${escapeHtml(id)}: ${escapeHtml(JSON.stringify(value))}</li>`).join("");
  const html = path.join(runDir, "contact-sheet.html");
  await writeFile(html, `<!doctype html><meta charset="utf-8"><title>Decoded assets</title><body style="font:14px sans-serif"><h1>Decoded assets</h1><ul>${counts}</ul><p>${cells.length} frames</p><div style="display:flex;flex-wrap:wrap;gap:8px">${cells.join("")}</div>`);
  await blocks.contactSheet({ label: "contact-sheet", htmlFile: html, salvagedDir: path.join(runDir, "salvaged"), outFile: path.join(runDir, "contact-sheet.png") });
}
