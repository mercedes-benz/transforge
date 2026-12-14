// Provides the in-builder check that a web build works under any URL path prefix.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

/** Node program run in web/ after the build; exits non-zero unless dist/ is prefix-safe, with non-empty assets and no root-absolute API calls. */
export const webAssetCheck = String.raw`import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
const nonEmpty = file => { try { return statSync(file).isFile() && statSync(file).size > 0; } catch { return false; } };
const scripts = dir => readdirSync(dir, { withFileTypes: true }).some(entry => entry.isDirectory() ?
  scripts(path.join(dir, entry.name)) : entry.name.endsWith(".js") && nonEmpty(path.join(dir, entry.name)));
const html = readFileSync("dist/index.html", "utf8");
const attribute = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const local = value => !/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(value) && !value.startsWith("//");
const assets = [];
for (const tag of html.match(/<(?:script|link|img|source)\b[^>]*>/gi) ?? []) {
  for (const match of tag.matchAll(attribute)) {
    const value = (match[1] ?? match[2] ?? "").trim();
    if (!local(value)) continue;
    if (value.startsWith("/")) process.exit(1);
    if (/^<(?:script|link)\b/i.test(tag) && !/\brel\s*=\s*["']?(?:icon|canonical)/i.test(tag)) assets.push(value.split(/[?#]/)[0]);
  }
}
if (assets.some(value => !nonEmpty(path.join("dist", value)))) process.exit(1);
if (!scripts("dist")) process.exit(1);
const bundles = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ?
  bundles(path.join(dir, entry.name)) : entry.name.endsWith(".js") ? [path.join(dir, entry.name)] : []);
const rootCalls = [/\bfetch\(\s*["'\x60]\/(?![\/\\])/, /\bnew\s+Request\(\s*["'\x60]\/(?![\/\\])/,
  /\.open\(\s*["'\x60][A-Za-z]+["'\x60]\s*,\s*["'\x60]\/(?![\/\\])/];
if (bundles("dist").some(file => rootCalls.some(call => call.test(readFileSync(file, "utf8"))))) process.exit(1);
`;
