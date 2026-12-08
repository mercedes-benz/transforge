// Implements legacy validation.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readLegacyText } from "./legacy-sql.ts";

type Citation = { path: string; line: number };
type Rule = { field: string; predicate: string; arguments: string[]; source: Citation };
const line = (text: string, index: number) => text.slice(0, index).split("\n").length;
const fieldName = /^[A-Za-z_][\w.]{0,119}$/;
const ignore = (value: string) => value.replace(/[^\r\n]/g, " ");

function jspValidation(source: string, path: string) {
  const body = source.replace(/<%--[\s\S]*?--%>|<!--[\s\S]*?-->/g, ignore);
  const tags = /<([\w:-]+)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const attributes = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
  const supported = new Set(["required", "minlength", "maxlength", "pattern", "min", "max"]);
  const rules: Rule[] = [];
  const unresolved: Citation[] = [];
  for (const tag of body.matchAll(tags)) {
    const attrs = [...tag[2]!.matchAll(attributes)].map(match => [match[1]!.toLowerCase(), match[2] ?? match[3] ?? match[4]] as const);
    const validation = attrs.filter(([key]) => supported.has(key) || key === "validate");
    if (!validation.length) continue;
    const cite = { path, line: line(body, tag.index) };
    if (new Set(attrs.map(item => item[0])).size !== attrs.length) { unresolved.push(cite); continue; }
    const values = new Map(attrs);
    const name = values.get("name") ?? values.get("property") ?? "";
    const knownControl = /^(?:input|textarea|select|html:(?:text|password|textarea|select))$/i.test(tag[1]!);
    for (const [predicate, value] of validation) {
      if (predicate === "validate" && value?.toLowerCase() === "false") continue;
      const valid = predicate === "required" ? value === undefined || /^(?:required|true)?$/i.test(value) :
        predicate === "pattern" ? Boolean(value && value.length <= 200 && !/[<&]|\$\{/.test(value)) :
          predicate === "min" || predicate === "max" ? /^-?\d+(?:\.\d+)?$/.test(value ?? "") : /^\d{1,7}$/.test(value ?? "");
      if (predicate !== "validate" && knownControl && fieldName.test(name) && valid)
        rules.push({ field: name, predicate, arguments: predicate === "required" ? [] : [value!], source: cite });
      else unresolved.push(cite);
    }
  }
  return { rules, unresolved };
}

const cleanupTokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;
const errorAdds = /\b(?:errors?|messages?|actionErrors|actionMessages)\s*\.\s*add\s*\(|\b(?:new\s+Action(?:Error|Message)|saveErrors|addFieldError)\s*\(/gi;
const condition = /\bif\s*\(\s*\w+\.get([A-Z]\w*)\(\)\s*(==\s*null|\.isEmpty\(\)|\.length\(\)\s*[<>]\s*\d+)\s*\)\s*\{?\s*((?:errors?|messages?|actionErrors|actionMessages)\s*\.\s*add\s*\(\s*"([\w.]+)"\s*,\s*new\s+Action(?:Error|Message)\s*\(\s*"[\w.]+"\s*\)\s*\)\s*;)/gi;

function actionValidation(source: string, path: string) {
  const body = source.replace(cleanupTokens, value => value.startsWith("/") ? ignore(value) : value);
  const rules: Rule[] = [];
  const recognized: [number, number][] = [];
  for (const item of body.matchAll(condition)) {
    const projected = item[1]!.replace(/^./, char => char.toLowerCase());
    const field = item[4]!;
    if (projected !== field) continue;
    const bound = /([<>])\s*(\d+)/.exec(item[2]!);
    const predicate = bound ? bound[1] === ">" ? "maxlength" : "minlength" : item[2]!.includes("null") ? "non-null" : "nonempty";
    rules.push({ field, predicate, arguments: bound ? [bound[2]!] : [], source: { path, line: line(body, item.index) } });
    recognized.push([item.index, item.index + item[0].length]);
  }
  const unresolved = [...body.matchAll(errorAdds)]
    .filter(item => !recognized.some(([start, end]) => item.index >= start && item.index < end))
    .map(item => ({ path, line: line(body, item.index) }));
  return { rules, unresolved };
}

/** Returns legacy Validation. */
export async function legacyValidation(root: string, unitsByPath: ReadonlyMap<string, ReadonlySet<string>>, paths: readonly string[]) {
  const rules: (Rule & { unit: string })[] = [];
  const unresolved: Citation[] = [];
  for (const path of [...new Set(paths)].sort()) {
    if (!/(?:\.jsp|(?:Action|Form)\.java)$/i.test(path)) continue;
    try {
      const text = await readLegacyText(root, path);
      const result = /\.jsp$/i.test(path) ? jspValidation(text, path) : actionValidation(text, path);
      unresolved.push(...result.unresolved);
      const units = [...unitsByPath.get(path) ?? []].sort();
      for (const rule of result.rules) {
        if (!units.length) unresolved.push(rule.source);
        for (const unit of units) rules.push({ unit, ...rule });
      }
    } catch { unresolved.push({ path, line: 1 }); }
  }
  return { rules, unresolved: [...new Map(unresolved.map(cite => [JSON.stringify(cite), cite])).values()] };
}
