// Implements struts selector evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import ts from "typescript";

/** Describes struts Selector Profile. */
export type StrutsSelectorProfile = {
  tags: readonly { name: string; pathAttribute: string; methodAttribute: string; parameter: string }[];
  submitHelpers: readonly { name: string; pathArgument: number; targetArgument: number }[];
};
type Pair = { id: string; strutsPath: string; parameter: string; method: string; configuration?: EvidenceSite;
  forwardedTo?: EvidenceSite & { strutsPath: string } };
type Fragment = { file: string; blob: string; text: string | undefined };
type EvidenceSite = { path: string; blob: string; line: number };
type Evidence = EvidenceSite & { kind: "literal-target" | "form-selector" | "tag-selector" | "dynamic-target" | "unread" };
type Reference = { strutsPath?: string; parameter: string; method?: string; evidence: Evidence };
const methodName = /^[A-Za-z_$][\w$]*$/;
const pathPart = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const markup = /\.(?:jsp|jspx|jsh|jspf|html?|xml|tld)$/i;
const script = /\.(?:js|mjs|cjs)$/i;
/** Defines selector Source. */
export const selectorSource = (file: string) => markup.test(file) || script.test(file);

const mask = (text: string) => text.replace(/[^\n]/g, " ");
const blank = (text: string) => text.replace(/<%--[\s\S]*?--%>|<!--[\s\S]*?-->/g, mask);
const tags = /<(\/?)([A-Za-z][\w:-]*)\b((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
const attributes = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const tagAttrs = (text: string) => new Map([...text.matchAll(attributes)].map(match =>
  [match[1]!.toLowerCase(), match[2] ?? match[3]!] as const));

function absolutePath(value: string, allowExtensionless: boolean) {
  const path = value.endsWith(".do") ? value.slice(0, -3) : allowExtensionless ? value : "";
  return path.startsWith("/") && pathPart.test(path.slice(1)) ? path : undefined;
}

function references(source: Fragment, profile: StrutsSelectorProfile, parameters: readonly string[]): Reference[] {
  const found: Reference[] = [];
  const input = source.text ?? "";
  const site = (offset: number, kind: Evidence["kind"]): Evidence =>
    ({ path: source.file, blob: source.blob, line: input.slice(0, offset).split("\n").length, kind });
  const add = (parameter: string, offset: number, strutsPath?: string, method?: string,
    kind?: "literal-target" | "form-selector" | "tag-selector") => found.push({ strutsPath, parameter, method,
    evidence: site(offset, strutsPath && method ? kind ?? "literal-target" : "dynamic-target") });
  if (source.text === undefined) return parameters.map(parameter => ({ parameter, evidence: site(0, "unread") }));

  function target(raw: string, offset: number, prefix?: string, dynamic = false) {
    const value = raw.replaceAll("&amp;", "&").split("#")[0]!;
    const marker = value.indexOf("?");
    if (marker < 0) return;
    const path = value.slice(0, marker), query = value.slice(marker + 1);
    if (!path.endsWith(".do") && !path.includes("${") && !path.includes("<%")) return;
    const strutsPath = absolutePath(prefix !== undefined ? "/" + (prefix ? prefix + "/" : "") + path : path, false);
    const queryParts = query.split("&").map(part => {
      const split = part.indexOf("=");
      return split < 0 ? [part, ""] : [part.slice(0, split), part.slice(split + 1)];
    });
    for (const parameter of parameters) {
      const matching = queryParts.filter(([key]) => key === parameter);
      if (!matching.length) continue;
      const method = matching.length === 1 ? matching[0]![1]! : "";
      add(parameter, offset, strutsPath, (!dynamic || query.indexOf("&", query.indexOf(parameter + "=")) >= 0) &&
        methodName.test(method) ? method : undefined);
    }
  }

  function scriptReferences(code: string, base: number, depth = 0) {
    const tree = ts.createSourceFile("source.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const literal = (node: ts.Node | undefined) => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      ? node.text : undefined;
    const prefixOf = (node: ts.Expression): string | undefined => {
      if (ts.isParenthesizedExpression(node)) return prefixOf(node.expression);
      if (ts.isTemplateExpression(node)) return node.head.text;
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return prefixOf(node.left);
      return literal(node);
    };
    const visit = (node: ts.Node) => {
      const offset = base + node.getStart(tree);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        const helper = profile.submitHelpers.find(entry => entry.name === name);
        if (helper) {
          const scope = literal(node.arguments[helper.pathArgument]);
          const receiver = node.arguments[helper.targetArgument];
          const value = literal(receiver);
          const path = scope !== undefined && (scope === "" || pathPart.test(scope)) ? scope : undefined;
          const raw = value ?? (receiver && prefixOf(receiver));
          if (raw !== undefined) target(raw, offset, path, value === undefined);
          else for (const parameter of parameters) add(parameter, offset);
          node.arguments.forEach((arg, index) => { if (index !== helper.targetArgument) visit(arg); });
          return;
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const left = prefixOf(node.left);
        if (left?.includes(".do?")) {
          const a = literal(node.left), b = literal(node.right);
          target(a !== undefined && b !== undefined ? a + b : left, offset, undefined, a === undefined || b === undefined);
          return;
        }
      }
      if (ts.isTemplateExpression(node)) {
        target(node.head.text, offset, undefined, true);
        return;
      }
      const value = literal(node);
      if (value?.startsWith("javascript:") && depth === 0) scriptReferences(value.slice("javascript:".length), offset, 1);
      else if (value?.includes(".do?")) target(value, offset);
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }

  if (script.test(source.file)) {
    scriptReferences(input, 0);
    return found;
  }
  if (!markup.test(source.file)) return found;
  const body = blank(input).replace(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi, (whole: string, code: string, offset: number) => {
    const js = code.replace(/<%[\s\S]*?%>|<\/?[\w-]+:[\w-]+\b[^>]*>/g, expression => expression.replace(/[^\n]/g, "~"));
    scriptReferences(js, offset + whole.indexOf(">") + 1);
    return mask(whole);
  });
  let form: { path?: string } | undefined;
  for (const tag of body.matchAll(tags)) {
    const [, close, rawName, rest] = tag;
    const name = rawName!.toLowerCase();
    const attrs = tagAttrs(rest!);
    const template = profile.tags.find(entry => entry.name.toLowerCase() === name);
    if (close) {
      if (name === "form" || name.endsWith(":form")) form = undefined;
      continue;
    }
    if (template) {
      const prefix = attrs.get(template.pathAttribute.toLowerCase()), value = attrs.get(template.methodAttribute.toLowerCase());
      if (parameters.includes(template.parameter) && (prefix || value)) add(template.parameter, tag.index,
        prefix && pathPart.test(prefix) && value && methodName.test(value) ? "/" + prefix + "/" + value : undefined,
        value && methodName.test(value) ? value : undefined, "tag-selector");
    }
    if (name === "form" || name.endsWith(":form")) form = { path: absolutePath((attrs.get("action") ?? "").split("?")[0]!, true) };
    if (form && (name === "input" || name.endsWith(":hidden"))) {
      const parameter = attrs.get("name") ?? attrs.get("property");
      const value = attrs.get("value");
      if (parameter && parameters.includes(parameter))
        add(parameter, tag.index, form.path, value && methodName.test(value) ? value : undefined, "form-selector");
    }
    for (const [attribute, value] of attrs) {
      if (/^on[a-z]+$/.test(attribute) || attribute === "href" && value.startsWith("javascript:")) {
        scriptReferences(value.replace(/^javascript:/, ""), tag.index);
      } else if (["href", "page", "action", "path", "forward"].includes(attribute) || attribute === "value" && name.endsWith(":url")) {
        target(value, tag.index);
      }
    }
  }
  return found;
}

/** Returns struts Selector Evidence. */
export function strutsSelectorEvidence(pairs: readonly Pair[], sources: readonly Fragment[], profile: StrutsSelectorProfile) {
  const parameters = [...new Set(pairs.map(pair => pair.parameter))].sort();
  const refs = sources.flatMap(source => references(source, profile, parameters));
  const precise = new Map<string, Evidence[]>();
  const uncertain = new Map<string, Evidence[]>();
  const record = (index: Map<string, Evidence[]>, key: string, evidence: Evidence) => {
    const existing = index.get(key) ?? [];
    if (!existing.some(site => site.path === evidence.path && site.line === evidence.line && site.kind === evidence.kind)) existing.push(evidence);
    index.set(key, existing);
  };
  for (const ref of refs) {
    const key = JSON.stringify([ref.strutsPath, ref.parameter, ref.method]);
    record(ref.strutsPath && ref.method ? precise : uncertain, key, ref.evidence);
  }
  const invoked: { id: string; evidence: Evidence[] }[] = [];
  const reachableOnly: string[] = [];
  const reviewRequired: { id: string; evidence: Evidence[] }[] = [];
  for (const pair of pairs) {
    const evidence = [...precise.get(JSON.stringify([pair.strutsPath, pair.parameter, pair.method])) ?? []];
    if (pair.forwardedTo && pair.configuration) evidence.push({ ...pair.configuration, kind: "literal-target" });
    const review = [...uncertain.get(JSON.stringify([pair.strutsPath, pair.parameter, undefined])) ?? [],
      ...uncertain.get(JSON.stringify([undefined, pair.parameter, pair.method])) ?? [],
      ...uncertain.get(JSON.stringify([undefined, pair.parameter, undefined])) ?? []];
    if (evidence.length) invoked.push({ id: pair.id, evidence });
    else if (review.length) reviewRequired.push({ id: pair.id, evidence: review });
    else reachableOnly.push(pair.id);
  }
  const pairKeys = new Set(pairs.map(pair => JSON.stringify([pair.strutsPath, pair.parameter, pair.method])));
  const matchedPaths = new Set(pairs.map(pair => JSON.stringify([pair.strutsPath, pair.parameter])));
  const unmatched = refs.filter(ref => ref.strutsPath &&
    (ref.method ? !pairKeys.has(JSON.stringify([ref.strutsPath, ref.parameter, ref.method])) :
      !matchedPaths.has(JSON.stringify([ref.strutsPath, ref.parameter]))));
  return { invoked, reachableOnly, reviewRequired, dynamicSelectors: refs.filter(ref => ref.evidence.kind === "dynamic-target"), unmatched };
}
