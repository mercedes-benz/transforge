// Implements legacy sql.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

/** Read Legacy Text. */
export async function readLegacyText(root: string, relative: string) {
  const checkout = await realpath(root);
  const file = path.resolve(checkout, relative);
  if (path.isAbsolute(relative) || !file.startsWith(checkout + path.sep) || await realpath(file) !== file)
    throw new Error("Unsupported legacy source path.");
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 8_388_608) throw new Error("Unsupported legacy source file.");
  const bytes = await readFile(file);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("shift_jis", { fatal: true }).decode(bytes); }
}

const tokens = /\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|[A-Za-z_][\w$#]*|[^\s]/gy;
const name = /^(?:[A-Za-z_][\w$#]*|"[A-Za-z_][\w$#]*")$/;
const word = (text: string) => /^[A-Za-z_]/.test(text) ? text.toUpperCase() : text;
const normalized = (text: string) => text.replace(/^"|"$/g, "").toUpperCase();
const heads = new Map([["INSERT", "INTO"], ["UPDATE", ""], ["DELETE", "FROM"], ["MERGE", "INTO"], ["TRUNCATE", "TABLE"]]);

/** Returns legacy Sql Sites. */
export function legacySqlSites(text: string, path: string, startLine = 1) {
  const stream: { text: string; line: number; column: number }[] = [];
  const unresolved = new Set<number>();
  let line = startLine, column = 1;
  for (const match of text.matchAll(tokens)) {
    const raw = match[0];
    if (raw === "'" || raw === '"' || raw === "/" && text[match.index + 1] === "*") unresolved.add(line);
    if (!/^\s|^--|^\/\*/.test(raw)) stream.push({ text: word(raw), line, column });
    const lines = raw.split("\n");
    line += lines.length - 1;
    column = lines.length > 1 ? lines.at(-1)!.length + 1 : column + raw.length;
  }
  const sites: { kind: "sql-write"; path: string; line: number; column: number; operation: string; table: string }[] = [];
  const at = (index: number) => stream[index]?.text ?? "";
  const open: number[] = [];
  for (const [index, token] of stream.entries()) {
    const op = token.text;
    if (op === "(") open.push(token.line);
    if (op === ")" && open.pop() === undefined) unresolved.add(token.line);
    if (op === "EXECUTE" || op === "EXEC" || op === "DBMS_SQL" || op === "CALL" ||
        ["CREATE", "ALTER", "DROP", "RENAME", "REPLACE"].includes(op) ||
        op === "INSERT" && ["ALL", "FIRST"].includes(at(index + 1))) unresolved.add(token.line);
    if (!heads.has(op) || (op === "UPDATE" && at(index - 1) === "FOR") ||
        (["INSERT", "UPDATE", "DELETE"].includes(op) && at(index - 1) === "THEN" && !name.test(at(index + 1)))) continue;
    const head = heads.get(op);
    let cursor = index + 1;
    if (head === at(cursor)) cursor++;
    else if (head && op !== "DELETE") { unresolved.add(token.line); continue; }
    const parts = [];
    while (name.test(at(cursor))) {
      parts.push(normalized(at(cursor++)));
      if (at(cursor) !== ".") break;
      cursor++;
    }
    const next = at(cursor);
    const set = next === "SET" ? cursor : next === "AS" ? cursor + 2 : cursor + 1;
    if (!parts.length || at(cursor - 1) === "." || parts.length > 2 ||
        op === "UPDATE" && (at(set) !== "SET" || !name.test(at(set + 1)) || !["=", "."].includes(at(set + 2))) ||
        op === "INSERT" && !["(", "VALUES", "SELECT", "WITH", "DEFAULT"].includes(next) ||
        op === "MERGE" && at(cursor + (next === "AS" ? 2 : next === "USING" ? 0 : 1)) !== "USING") {
      unresolved.add(token.line);
      continue;
    }
    sites.push({ kind: "sql-write", path, line: token.line, column: token.column, operation: op.toLowerCase(), table: parts.join(".") });
  }
  for (const line of open) unresolved.add(line);
  return { sites, unresolved: [...unresolved].sort((a, b) => a - b).map(line => ({ path, line })) };
}
