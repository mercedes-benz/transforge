// Implements legacy embedded sql.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { legacySqlSites, readLegacyText } from "./legacy-sql.ts";

const lex = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\s+|[^\s]/g;
const sqlStart = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|EXECUTE|CREATE|ALTER|DROP|RENAME|REPLACE)\b\s*|BEGIN\b|WITH\b)/i;
const literal = (value: string) => value.startsWith('"') && !value.startsWith('"""') && value.length >= 2;
const sourceLine = (text: string, offset: number) => text.slice(0, offset).split("\n").length;

function embedded(text: string, path: string) {
  const snippets = /\.jsp$/i.test(path) ?
    [...text.matchAll(/<%--[\s\S]*?--%>|<%([!=]?[\s\S]*?)%>|<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)]
      .flatMap(match => {
        const script = match[1] ?? match[2];
        return script === undefined ? [] : [{ text: script, base: match.index + match[0].indexOf(script) }];
      }) : [{ text, base: 0 }];
  const sites: ReturnType<typeof legacySqlSites>["sites"] = [];
  const unresolved = new Set<number>();
  for (const snippet of snippets) {
    const tokens = [...snippet.text.matchAll(lex)].filter(item => !/^\s|^\/\/|^\/\*/.test(item[0]));
    for (let cursor = 0; cursor < tokens.length; cursor++) {
      const item = tokens[cursor]!;
      if (!literal(item[0])) {
        if (item[0].startsWith('"""') && sqlStart.test(item[0].slice(3))) unresolved.add(sourceLine(text, snippet.base + item.index));
        continue;
      }
      let raw = item[0].slice(1, -1);
      let end = cursor;
      while (tokens[end + 1]?.[0] === "+" && literal(tokens[end + 2]?.[0] ?? "")) {
        end += 2;
        raw += tokens[end]![0].slice(1, -1);
      }
      if (!sqlStart.test(raw)) continue;
      const line = sourceLine(text, snippet.base + item.index);
      const column = snippet.base + item.index - text.lastIndexOf("\n", snippet.base + item.index - 1);
      if (tokens[cursor - 1]?.[0] === "+" || tokens[end + 1]?.[0] === "+") {
        unresolved.add(line);
        cursor = end;
        continue;
      }
      try {
        const sql = JSON.parse('"' + raw + '"') as string;
        const found = legacySqlSites(sql, path, line);
        if (found.unresolved.length) unresolved.add(line);
        sites.push(...found.sites.map(site => ({ ...site, line, column })));
      } catch { unresolved.add(line); }
      cursor = end;
    }
  }
  if (/\.jsp$/i.test(path) && /<%(?![^]*?%>)/.test(text)) unresolved.add(sourceLine(text, text.lastIndexOf("<%")));
  return { sites, unresolved: [...unresolved].map(line => ({ path, line })) };
}

/** Scan Legacy Sql. */
export async function scanLegacySql(root: string, paths: readonly string[], extensions = /\.(sql|java|jsp)$/i) {
  const sites: ReturnType<typeof legacySqlSites>["sites"] = [];
  const skipped = [];
  for (const path of [...new Set(paths)].sort()) {
    if (!extensions.test(path)) continue;
    try {
      const source = await readLegacyText(root, path);
      const result = /\.sql$/i.test(path) ? legacySqlSites(source, path) : embedded(source, path);
      sites.push(...result.sites);
      skipped.push(...result.unresolved.map(item => ({ ...item, reason: "Malformed, dynamic or unsupported SQL." })));
    } catch { skipped.push({ path, line: 1, reason: "Unavailable or unsupported SQL source." }); }
  }
  return { sites: [...new Map(sites.map(site => [JSON.stringify(site), site])).values()], skipped };
}
