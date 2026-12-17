// Reads Thymeleaf templates: fragment definitions, fragment references, forms, bound fields and message keys.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export type TemplateForm = { object?: string; method: string; action?: string; line: number; fields: string[] };
export type TemplateInfo = { fragments: { name: string; line: number; onRoot: boolean }[]; references: { template: string; line: number }[];
  forms: TemplateForm[]; messageKeys: boolean };

const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** Returns the template name (relative to the templates root, without extension) of a Thymeleaf template path. */
export function templateName(file: string) {
  const match = /(?:^|\/)templates\/(.+)\.html$/i.exec(file);
  return match?.[1];
}

const attribute = (tag: string, name: string) =>
  new RegExp(`(?:^|\\s)${name.replace(":", "\\:")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1, 3).find(value => value !== undefined);

/** Parses one Thymeleaf template. */
export function parseTemplate(source: string): TemplateInfo {
  const text = source.replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\n]/g, " "));
  const fragments = [...text.matchAll(/<([\w:-]+)\b([^<>]*?)\bth:fragment\s*=\s*"\s*([\w-]+)[^"]*"[^<>]*>/g)]
    .map(match => ({ name: match[3]!, line: lineAt(text, match.index), onRoot: match[1]!.toLowerCase() === "html" }));
  const references = [...text.matchAll(/\bth:(?:replace|insert|include)\s*=\s*"\s*(?:~\{\s*)?([\w./-]+)\s*::/g)]
    .map(match => ({ template: match[1]!, line: lineAt(text, match.index) }));
  const forms: TemplateForm[] = [];
  for (const open of text.matchAll(/<form\b([^<>]*)>/gi)) {
    const end = text.indexOf("</form>", open.index);
    const region = text.slice(open.index, end < 0 ? undefined : end);
    const attrs = open[1]!;
    const object = /\$\{\s*([\w.]+)\s*\}/.exec(attribute(attrs, "th:object") ?? "")?.[1];
    const action = /@\{\s*((?:[^{}]|\{[^}]*\})*?)\s*\}/.exec(attribute(attrs, "th:action") ?? "")?.[1]?.replace(/\(.*$/, "").trim() ?? attribute(attrs, "action");
    const found: { at: number; name: string }[] = [];
    for (const field of region.matchAll(/\bth:field\s*=\s*"\s*\*\{\s*(\w+)\s*\}"/g)) found.push({ at: field.index, name: field[1]! });
    for (const call of region.matchAll(/\bth:(?:replace|insert|include)\s*=\s*"[^"]*::\s*\w+\s*\(([^)]*)\)/g)) {
      const second = /^\s*[^,]*,\s*'(\w+)'/.exec(call[1]!)?.[1];
      if (second) found.push({ at: call.index, name: second });
    }
    const fields = new Set(found.sort((a, b) => a.at - b.at).map(item => item.name));
    forms.push({ object, method: (attribute(attrs, "method") ?? "get").toUpperCase(), action: action?.split("?")[0], line: lineAt(text, open.index),
      fields: [...fields] });
  }
  return { fragments, references, forms, messageKeys: /#\{/.test(text) };
}
