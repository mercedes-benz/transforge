// Rejects candidates that render captured legacy pages or reviewed fixture data from source instead of from the database.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { runSeedSnapshot } from "./seed-sql.ts";
import type { BuildDiagnostic } from "./build-diagnostics.ts";

const maxFileBytes = 2_000_000, maxFiles = 2000, textRun = 120, markupRun = 400;
const skipped = new Set([".git", "node_modules", "target", "dist", "vendor", "storage"]);
const injection = /dangerouslySetInnerHTML|\.innerHTML\s*=(?!=)|\.outerHTML\s*=(?!=)|insertAdjacentHTML\s*\(|document\.write\s*\(/;
type Source = { file: string; text: string; web: boolean };

async function walk(root: string, folder: string, test: RegExp, limit: number, out: string[] = []) {
  for (const entry of await readdir(path.join(root, folder), { withFileTypes: true }).catch(() => [])) {
    if (out.length >= limit || skipped.has(entry.name) || entry.isSymbolicLink()) continue;
    const relative = `${folder}/${entry.name}`;
    if (entry.isDirectory()) await walk(root, relative, test, limit, out);
    else if (entry.isFile() && test.test(relative)) out.push(relative);
  }
  return out;
}

async function candidateSources(target: string): Promise<Source[]> {
  const web = await walk(target, "web/src", /\.[cm]?[jt]sx?$/, maxFiles);
  const java = await walk(target, "backend/src", /\.(?:java|cs)$/, maxFiles);
  const files = [...web.map(file => ({ file, web: true })), ...java.map(file => ({ file, web: false }))]
    .filter(({ file }) => !/(?:^|\/)(?:__tests__|test|tests)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)).slice(0, maxFiles);
  const sources: Source[] = [];
  for (const { file, web: isWeb } of files) {
    const info = await lstat(path.join(target, file)).catch(() => undefined);
    if (info?.isFile() && info.size <= maxFileBytes) sources.push({ file, web: isWeb, text: await readFile(path.join(target, file), "utf8").catch(() => "") });
  }
  return sources;
}

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Returns the visible text of captured markup: scripts, styles and tags removed, entities decoded, whitespace collapsed. */
export function visibleText(markup: string) {
  return collapse(markup.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]*>/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, name: string) => entities[name.toLowerCase()] ??
      (name.startsWith("#") ? String.fromCodePoint(name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1))) : match)));
}

/** Returns the first run of `length` characters that both texts share, using a rolling hash that is verified on a hit. */
export function sharedRun(reference: string, source: string, length: number) {
  if (reference.length < length || source.length < length) return;
  const base = 257, modulus = 1_000_000_007;
  let power = 1;
  for (let index = 1; index < length; index++) power = power * base % modulus;
  const hashes = (text: string, visit: (hash: number, start: number) => string | undefined) => {
    let hash = 0;
    for (let index = 0; index < text.length; index++) {
      if (index >= length) hash = ((hash - text.charCodeAt(index - length) * power) % modulus + modulus) % modulus;
      hash = (hash * base + text.charCodeAt(index)) % modulus;
      if (index >= length - 1) { const found = visit(hash, index - length + 1); if (found !== undefined) return found; }
    }
  };
  const known = new Set<number>();
  hashes(reference, hash => { known.add(hash); return undefined; });
  return hashes(source, (hash, start) => {
    if (!known.has(hash)) return;
    const window = source.slice(start, start + length);
    return reference.includes(window) ? window : undefined;
  });
}

async function legacyPages(runDir: string) {
  const root = path.join(runDir, "inventory", "legacy-ui");
  const pages: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => []))
    if (entry.isDirectory()) pages.push(await readFile(path.join(root, entry.name, "page.html"), "utf8").catch(() => ""));
  return pages.filter(Boolean);
}

async function mentionedInLegacySource(runDir: string, values: Set<string>) {
  const found = new Set<string>();
  const files = await walk(path.join(runDir), "source", /\.(?:php|blade\.php|java|jsp|jspx|xml|properties|json|ya?ml|txt|html?|[cm]?[jt]sx?|vue|sql|md)$/i, 20_000);
  for (const file of files) {
    if (found.size === values.size) break;
    const info = await lstat(path.join(runDir, file)).catch(() => undefined);
    if (!info?.isFile() || info.size > maxFileBytes) continue;
    const text = await readFile(path.join(runDir, file), "utf8").catch(() => "");
    for (const value of values) if (!found.has(value) && text.includes(value)) found.add(value);
  }
  return found;
}

/** Collects text a source file would render or return: string literals, template text and JSX text. */
function literals(text: string, web: boolean) {
  const found = [...text.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)].map(match => match[1] ?? match[2] ?? match[3] ?? "");
  if (web) found.push(...[...text.matchAll(/>([^<>{}]{8,})</g)].map(match => match[1]!));
  return found;
}

/** Checks web and backend sources for HTML injection, captured page content and hardcoded reviewed fixture data. */
export async function checkEmbeddedContent(runDir: string) {
  const sources = await candidateSources(path.join(runDir, "target"));
  const diagnostics: BuildDiagnostic[] = [];
  const add = (file: string, message: string) => { if (!diagnostics.some(item => item.file === file && item.message === message)) diagnostics.push({ file, message }); };
  for (const { file, text, web } of sources)
    if (web && injection.test(text)) add(file, `${file} injects HTML strings; render elements with React.createElement or JSX and never inject HTML strings.`);
  const pages = await legacyPages(runDir);
  if (pages.length) {
    const references = pages.map(page => ({ markup: collapse(page), text: visibleText(page) }));
    for (const { file, text } of sources) {
      const source = collapse(text);
      if (references.some(page => sharedRun(page.markup, source, markupRun) !== undefined) || references.some(page => sharedRun(page.text, source, textRun) !== undefined))
        add(file, `${file} embeds captured legacy page content; use page.html only as a structure and class-name reference and render every data value from the API.`);
    }
  }
  const snapshot = await runSeedSnapshot(runDir);
  const values = new Set<string>();
  for (const table of snapshot?.tables ?? []) for (const row of table.rows) for (const value of Object.values(row))
    if (typeof value === "string" && value.length >= 8 && /[A-Za-z]/.test(value) && values.size < 5000) values.add(value);
  if (values.size) {
    const prefixes = new Map<string, string[]>();
    for (const value of values) prefixes.set(value.slice(0, 8), [...prefixes.get(value.slice(0, 8)) ?? [], value]);
    const hits = new Map<string, string[]>();
    for (const { file, text, web } of sources) for (const literal of literals(text, web)) for (let index = 0; index + 8 <= literal.length; index++)
      for (const value of prefixes.get(literal.slice(index, index + 8)) ?? []) if (literal.startsWith(value, index)) hits.set(value, [...hits.get(value) ?? [], file]);
    const unique = new Set([...hits.keys()].slice(0, 50));
    const known = unique.size ? await mentionedInLegacySource(runDir, unique) : new Set<string>();
    for (const [value, files] of hits) if (unique.has(value) && !known.has(value)) for (const file of new Set(files))
      add(file, `${file} hardcodes reviewed fixture data ("${value.slice(0, 40)}…"); load it from the database through the API.`);
  }
  return { passed: diagnostics.length === 0, failures: diagnostics.map(item => item.message), diagnostics };
}
