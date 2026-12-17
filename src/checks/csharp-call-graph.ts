// Verifies that generated ASP.NET Core entry points are routed and reach PostgreSQL data access.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { csAttr, csAttrString, csOutline, csSimpleName, type CsFile, type CsType } from "../../modules/legacy-inventory/csharp-source.ts";
import type { checkJavaCallGraph } from "./java-call-graph.ts";

type Result = Awaited<ReturnType<typeof checkJavaCallGraph>>;
type Located = { file: string; type: CsType; parsed: CsFile };
const maxDepth = 6;
const dataAccess = new Set(["NpgsqlDataSource", "NpgsqlConnection", "NpgsqlCommand", "CreateCommand", "ExecuteReader", "ExecuteReaderAsync",
  "ExecuteScalar", "ExecuteScalarAsync", "ExecuteNonQuery", "ExecuteNonQueryAsync", "FromSqlRaw", "FromSqlInterpolated", "FromSql"]);
const dapper = /^(?:Query|Execute)[A-Za-z]*$/;
const connectionType = /^(?:NpgsqlConnection|NpgsqlDataSource|IDbConnection|DbConnection)$/;
const balanced = (file: CsFile) => file.tokens.every((token, i) => token.kind !== "punct" || !"([{)]}".includes(token.text) || file.pair[i] !== undefined);

function route(type: CsType, method: CsType["methods"][number]) {
  const literal = csAttrString(csAttr(method.attrs, "HttpGet"));
  if (literal === undefined) return;
  if (literal.startsWith("~/")) return "/" + literal.slice(2).replace(/^\/+|\/+$/g, "");
  const prefix = csAttrString(csAttr(type.attrs, "Route")) ?? "";
  return "/" + [prefix, literal].map(part => part.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
}

function reaches(types: ReadonlyMap<string, Located[]>, owner: Located, name: string, depth: number, seen: Set<string>): boolean {
  const key = `${owner.type.qualified}#${name}`;
  if (depth > maxDepth || seen.has(key)) return false;
  seen.add(key);
  const members = new Map([...owner.type.fields, ...owner.type.props].map(item => [item.name, csSimpleName(item.type)]));
  for (const params of owner.type.ctors) for (const param of params) members.set(param.name, csSimpleName(param.type));
  const contexts = [...types.values()].flat().filter(item => item.type.bases.includes("DbContext"));
  const sets = new Set(contexts.flatMap(item => item.type.props.filter(prop => csSimpleName(prop.type) === "DbSet" || /^DbSet</.test(prop.type)).map(prop => prop.name)));
  const connected = owner.parsed.tokens.some(item => connectionType.test(item.text));
  for (const method of owner.type.methods.filter(item => item.name === name)) {
    const body = owner.parsed.tokens.slice(method.body[0], method.body[1] + 1);
    for (const [i, token] of body.entries()) {
      if (token.kind !== "id") continue;
      const before = body[i - 1]?.text, next = body[i + 1]?.text;
      if (dataAccess.has(token.text) || (token.text === "Set" && next === "<" && before === ".") ||
          (before === "." && sets.has(token.text)) ||
          (before === "." && dapper.test(token.text) && next === "(" && connected)) return true;
      if (next !== "(") continue;
      const receiver = before === "." ? body[i - 2]?.text : undefined;
      if (receiver === undefined || receiver === "this") {
        if (reaches(types, owner, token.text, depth + 1, seen)) return true;
      } else if (members.has(receiver)) {
        const target = resolve(types, members.get(receiver)!);
        if (target && reaches(types, target, token.text, depth + 1, seen)) return true;
      }
    }
  }
  return false;
}

function resolve(types: ReadonlyMap<string, Located[]>, name: string): Located | undefined {
  const found = types.get(name) ?? [];
  if (found.length === 1 && found[0]!.type.kind !== "interface") return found[0];
  if (found.length !== 1) return;
  const implementations = [...types.values()].flat().filter(item => item.type.kind === "class" && item.type.bases.includes(name));
  return implementations.length === 1 ? implementations[0] : undefined;
}

/** Checks C# entry points for the frozen routes, data flow and forbidden using directives. */
export async function checkCSharpCallGraph(root: string, sources: string[], expectedEndpoints: string[], bannedLibraries: string[] = [],
  routes: Record<string, string> = {}, partial = false): Promise<Result> {
  const failing = { passed: false, checked: [], unwired: [], missing: expectedEndpoints, forbidden: [], invalid: true,
    diagnostics: undefined, unwiredReasons: undefined, missingPrerequisites: undefined } as Result;
  if (!sources.length || (!partial && !expectedEndpoints.length) || new Set(sources).size !== sources.length ||
    new Set(expectedEndpoints).size !== expectedEndpoints.length || bannedLibraries.some(name => !/^[\w.-]{1,60}$/.test(name))) return failing;
  try {
    for (const [key, value] of Object.entries(routes))
      if (!expectedEndpoints.includes(key) || !/^[\w.]+#\w+\/\d+$/.test(key) || !/^\/[a-z0-9/-]+$/.test(value)) throw new Error("Invalid route contract.");
    const checkout = await realpath(root);
    const files = await Promise.all(sources.map(async relative => {
      if (!relative.endsWith(".cs") || relative.split("/").some(part => !part || part === "." || part === "..") || /[\\\r\n]/.test(relative))
        throw new Error("Invalid source path.");
      const full = path.join(checkout, relative);
      if (await realpath(full) !== full) throw new Error("Linked C# source is not supported.");
      const info = await stat(full);
      if (!info.isFile() || info.size > 1_000_000) throw new Error("Invalid C# source file.");
      return { file: relative, parsed: csOutline(await readFile(full, "utf8")) };
    }));
    if (!files.every(item => balanced(item.parsed))) return failing;
    const all: Located[] = files.flatMap(({ file, parsed }) => parsed.types.map(type => ({ file, type, parsed })));
    const byName = new Map<string, Located[]>();
    const qualified = new Set<string>();
    for (const item of all) {
      byName.set(item.type.name, [...byName.get(item.type.name) ?? [], item]);
      if (!item.type.mods.includes("partial") && qualified.has(item.type.qualified)) return failing;
      qualified.add(item.type.qualified);
    }
    const mapped = new Map<string, number>();
    for (const item of all) if (csAttr(item.type.attrs, "ApiController")) for (const method of item.type.methods) {
      const value = route(item.type, method);
      if (value) mapped.set(value, (mapped.get(value) ?? 0) + 1);
    }
    const checked: string[] = [], unwired: string[] = [];
    const unwiredReasons: Record<string, "route" | "flow"> = {};
    for (const key of expectedEndpoints) {
      const [name, method] = key.split("#") as [string, string];
      const [handler, arity] = method.split("/") as [string, string];
      const candidates = all.filter(item => item.type.kind === "class" && item.type.qualified === name);
      if (candidates.length !== 1) continue;
      const owner = candidates[0]!;
      checked.push(key);
      const handlers = owner.type.methods.filter(item => item.name === handler);
      const action = handlers.length === 1 && handlers[0]!.params.length === Number(arity) ? handlers[0] : undefined;
      const expected = routes[key];
      const actual = action && route(owner.type, action);
      const controller = csAttr(owner.type.attrs, "ApiController") && owner.type.bases.some(base => base === "ControllerBase" || base === "Controller");
      if (!action || !controller || !actual || (expected !== undefined && (actual !== expected || mapped.get(actual) !== 1))) {
        unwired.push(key); unwiredReasons[key] = "route"; continue;
      }
      const seen = new Set<string>();
      const members = new Map([...owner.type.fields, ...owner.type.props].map(item => [item.name, csSimpleName(item.type)]));
      for (const params of owner.type.ctors) for (const param of params) members.set(param.name, csSimpleName(param.type));
      const body = owner.parsed.tokens.slice(action.body[0], action.body[1] + 1);
      const wired = body.some((token, i) => {
        if (token.kind !== "id" || body[i + 1]?.text !== "(" || body[i - 1]?.text !== "." || !members.has(body[i - 2]?.text ?? "")) return false;
        const target = resolve(byName, members.get(body[i - 2]!.text)!);
        return target !== undefined && reaches(byName, target, token.text, 1, seen);
      });
      if (!wired) { unwired.push(key); unwiredReasons[key] = "flow"; }
    }
    const lowered = bannedLibraries.map(name => name.toLowerCase());
    const forbidden = [...new Set(files.flatMap(({ parsed }) => parsed.usings.flatMap(({ name }) => {
      const segments = name.toLowerCase().split(".");
      return lowered.filter(banned => segments.some(part => part === banned || part.startsWith(`${banned}-`)));
    })))].sort();
    checked.sort(); unwired.sort();
    const missing = expectedEndpoints.filter(key => !checked.includes(key));
    return { checked, unwired, forbidden, missing, invalid: false, ...(unwired.length ? { unwiredReasons } : {}),
      passed: !missing.length && !unwired.length && !forbidden.length } as Result;
  } catch { return failing; }
}
