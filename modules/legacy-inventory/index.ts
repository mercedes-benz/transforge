// Extracts a cited inventory from tracked legacy source files.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import type { InventoryDiagnostic } from "./dotnet-diagnostics.ts";
import type { UiFramework } from "./dotnet-razor.ts";
import { classifyLegacyFile, matchesResourceBundle, torquePeerKeys } from "./file-coverage.ts";
export { readLegacyInventory } from "./read-checkout.ts";

/** Lists the supported legacy inventory item categories. */
export const inventoryKinds = ["action", "screen", "form", "validation", "table", "error", "batch", "scheduler", "file-exchange"] as const;
/** Identifies a supported inventory item category. */
export type InventoryKind = typeof inventoryKinds[number];
type Citation = { path: string; line: number };
type Item = { id: string; kind: InventoryKind; name: string; citations: Citation[] };
type Link = { from: string; to: string; label: string };
export type InventoryOptions = { errorCode: RegExp; fileExchangePaths?: RegExp; adapter?: "laravel" | "dotnet" | "spring-mvc"; sqlDialect?: string;
  submodules?: { path: string; initialized: boolean }[] };
export type { InventoryDiagnostic } from "./dotnet-diagnostics.ts";
export type { UiFramework } from "./dotnet-razor.ts";
export type Source = { path: string; text: string; encoding: "utf-8" | "shift_jis" };
const xmlTags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!(?:[^"'[>]|"[^"]*"|'[^']*'|\[[\s\S]*?\])*?>|<(\/?)([\w:-]+)\b((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
const attributes = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const javaComments = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;
const stripJavaComments = (text: string) => text.replace(javaComments, token =>
  token.startsWith("/") ? token.replace(/[^\r\n]/g, " ") : token);
const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;
const stableId = (kind: InventoryKind, name: string) => `${kind}:${createHash("sha256").update(name).digest("hex")}`;
/** Extracts domain items and links with citations to legacy source lines. */
export function extractLegacyInventory(sources: readonly Source[], options: InventoryOptions, tracked = sources.map(source => source.path)) {
  const items = new Map<string, Item>();
  const links = new Map<string, Link>();
  const forwards = new Map<string, Set<string>>();
  const pending: { from: string; label: string; ref: string; kind: "screen" | "form" }[] = [];
  const validations: { form: string; id: string }[] = [];
  const java = new Map<string, { source: Source; text: string }>();
  const peers = new Map<string, string>();
  const actionTypes = new Map<string, string>();
  const formTypes = new Map<string, string>();
  const bundleDeclarations = new Map<string, Set<string>>();
  const tablesByPeerPath = new Map<string, string>();
  const importsByName = new Map<string, { occurrences: number; files: Set<string> }>();
  const byScreenPath = new Map<string, string>();
  const structuralJsp = new Map<string, "layout" | "fragment">();
  const directScreens = new Set<string>();
  const encodings: { path: string; encoding: Source["encoding"] }[] = [];
  const defined = new Set<string>();
  const referenced = new Set<string>();
  const code = new RegExp(options.errorCode.source, options.errorCode.flags.replace(/[gy]/g, ""));
  const exchange = options.fileExchangePaths && new RegExp(options.fileExchangePaths.source, options.fileExchangePaths.flags.replace(/[gy]/g, ""));
  function item(kind: InventoryKind, name: string, source: Source, index: number) {
    const id = stableId(kind, name);
    const citation = { path: source.path, line: lineAt(source.text, index) };
    const existing = items.get(id) ?? { id, kind, name, citations: [] };
    if (!existing.citations.some(other => other.path === citation.path && other.line === citation.line)) existing.citations.push(citation);
    items.set(id, existing);
    return id;
  }
  function link(from: string, to: string, label: string) {
    links.set(JSON.stringify([from, to, label]), { from, to, label });
  }
  function errors(source: Source, text: string, owner?: string) {
    for (const token of text.matchAll(/[a-zA-Z_][a-zA-Z0-9_]*/g)) {
      if (!code.test(token[0])) continue;
      const id = item("error", token[0], source, token.index);
      if (/\.(?:props|properties)$/i.test(source.path)) {
        const start = text.lastIndexOf("\n", token.index - 1) + 1;
        if (!text.slice(start, token.index).trim() && /^[ \t]*[:=]/.test(text.slice(token.index + token[0].length)))
          defined.add(token[0]);
      } else if (/\.java$/i.test(source.path)) referenced.add(token[0]);
      if (owner) link(owner, id, "references-error");
    }
  }
  const sortedSources = [...sources].sort((a, b) => a.path.localeCompare(b.path, "en"));
  for (const source of sortedSources) {
    const { path: file, text } = source;
    if (/\.jspx?$/i.test(file)) {
      const id = item("screen", file, source, 0);
      const webInf = file.indexOf("/WEB-INF/");
      byScreenPath.set(webInf >= 0 ? file.slice(webInf) : `/${file}`, id);
      errors(source, text, id);
    }
    if (exchange?.test(file)) {
      item("file-exchange", file, source, 0);
      encodings.push({ path: file, encoding: source.encoding });
    }
    if (/\.(?:properties|props)$/i.test(file)) errors(source, text);
    if (/\.java$/i.test(file)) {
      const clean = stripJavaComments(text);
      errors(source, clean);
      const pkg = /\bpackage\s+([\w.]+)\s*;/.exec(clean);
      const name = path.basename(file, ".java");
      java.set(pkg ? `${pkg[1]}.${name}` : name, { source, text: clean });
      for (const match of clean.matchAll(/^\s*import\s+(?:static\s+)?([\w.$]+(?:\.\*)?)\s*;/gm)) {
        const name = match[1]!;
        const usage = importsByName.get(name) ?? { occurrences: 0, files: new Set<string>() };
        usage.occurrences++;
        usage.files.add(file);
        importsByName.set(name, usage);
      }
      const table = /\bTABLE_NAME\s*=\s*"([\w.]+)"/.exec(clean);
      if (table && /Peer$/.test(name)) {
        const id = item("table", table[1]!.toUpperCase(), source, table.index);
        tablesByPeerPath.set(file, id);
        peers.set(name, id);
        if (name.startsWith("Base")) peers.set(name.slice(4), id);
      }
      const packageName = pkg?.[1] ?? "";
      const batch = /(?:^|\.)batch(?:\.[^.]+)?/i.exec(packageName);
      if (pkg && batch) item("batch", packageName.slice(0, batch.index + batch[0].length), source, pkg.index);
      const main = /\bstatic\s+void\s+main\s*\(/.exec(clean);
      if (!batch && main) item("batch", pkg ? `${pkg[1]}.${name}` : name, source, main.index);
      const job = /\b(?:implements|extends)\s+(?:[\w.]+\.)?(?:Job|QuartzJobBean)\b/.exec(clean);
      if (job) item("scheduler", pkg ? `${pkg[1]}.${name}` : name, source, job.index);
    }
    if (/(?:\.cron|(?:^|\/)crontab)$/i.test(file)) {
      for (const cron of text.matchAll(/^\s*(?!#)(?:@\w+|(?:[\d*?,/L#-]+[ \t]+){5})[ \t]*\S[^\r\n]*/gm))
        item("scheduler", `${file}:${lineAt(text, cron.index)}`, source, cron.index);
    }
    if (!/\.xml$/i.test(file)) continue;
    let action: string | undefined, definition: string | undefined, form: string | undefined;
    const struts = /(?:^|\/)struts-config[^/]*\.xml$/i.test(file);
    for (const tag of text.matchAll(xmlTags)) {
      if (!tag[2]) continue;
      const [ , close, name, rest = "" ] = tag;
      if (close) {
        if (name === "action") action = undefined;
        if (name === "definition") definition = undefined;
        if (name === "form") form = undefined;
        continue;
      }
      const attr = new Map([...rest.matchAll(attributes)].map(value => [value[1], value[2] ?? value[3]]));
      const named = attr.get("name"), target = attr.get("path"), type = attr.get("type");
      if (struts && name === "action" && target) {
        const id = item("action", `${file}#${target}`, source, tag.index);
        action = rest.trimEnd().endsWith("/") ? undefined : id;
        if (type) actionTypes.set(id, type);
        if (named) pending.push({ from: id, label: "uses-form", ref: `${file}#${named}`, kind: "form" });
        const input = attr.get("input");
        if (input) pending.push({ from: id, label: "renders", ref: input, kind: "screen" });
        const forward = attr.get("forward");
        if (forward) pending.push({ from: id, label: "renders", ref: forward, kind: "screen" });
      } else if (struts && name === "forward" && action && target) {
        pending.push({ from: action, label: "renders", ref: target, kind: "screen" });
      } else if (struts && name === "form-bean" && named) {
        const id = item("form", `${file}#${named}`, source, tag.index);
        if (type) formTypes.set(id, type);
      } else if (struts && name === "message-resources") {
        const bundle = attr.get("parameter");
        if (bundle && /^[\w$]+(?:\.[\w$]+)*$/.test(bundle)) {
          const key = bundle.replaceAll(".", "/");
          const modules = bundleDeclarations.get(key) ?? new Set<string>();
          modules.add(file);
          bundleDeclarations.set(key, modules);
        }
      } else if (name === "definition" && named) {
        definition = rest.trimEnd().endsWith("/") ? undefined : named;
        const value = attr.get("path") ?? attr.get("extends");
        if (value && /\.jspx?$/.test(value)) structuralJsp.set(value, "layout");
        if (value) forwards.set(named, new Set([...(forwards.get(named) ?? []), value]));
      } else if (name === "put" && definition && /\.jspx?$/.test(attr.get("value") ?? "")) {
        const jsp = attr.get("value")!;
        if (named && /^(?:header|footer|menu|nav|navigation|sidebar|banner|head)$/i.test(named)) structuralJsp.set(jsp, "fragment");
        forwards.set(definition, new Set([...(forwards.get(definition) ?? []), jsp]));
      } else if (name === "form" && named) {
        form = rest.trimEnd().endsWith("/") ? undefined : named;
      } else if (name === "field" && form && attr.get("property") && attr.get("depends")) {
        const id = item("validation", `${file}#${form}.${attr.get("property")}`, source, tag.index);
        validations.push({ form, id });
      } else if (name === "table" && named && /<database\b/.test(text)) {
        item("table", named.toUpperCase(), source, tag.index);
      } else if (name === "job" && named) {
        item("scheduler", `${file}#${named}`, source, tag.index);
      }
    }
  }
  const cite = (id: string, file: string) => {
    const node = items.get(id)!;
    if (!node.citations.some(citation => citation.path === file)) node.citations.push({ path: file, line: 1 });
  };
  for (const [id, type] of formTypes) {
    const definition = java.get(type);
    if (definition) cite(id, definition.source.path);
  }
  const moduleOwners = new Map<string, string>();
  for (const node of items.values()) if (node.kind === "action" || node.kind === "form") {
    const file = node.citations[0]!.path;
    if (!moduleOwners.has(file)) moduleOwners.set(file, node.id);
  }
  for (const source of sortedSources) {
    if (/\.(?:properties|props)$/i.test(source.path)) for (const [bundle, modules] of bundleDeclarations) {
      if (!matchesResourceBundle(source.path, bundle)) continue;
      for (const module of modules) if (moduleOwners.has(module)) cite(moduleOwners.get(module)!, source.path);
    }
    if (classifyLegacyFile(source.path, source.text) === "generated-torque") {
      const matches = new Set(torquePeerKeys(source.path).flatMap(peer => tablesByPeerPath.get(peer) ?? []));
      if (matches.size === 1) cite([...matches][0]!, source.path);
    }
  }
  const unresolved: { from: string; label: string; ref: string }[] = [];
  for (const validation of validations) {
    const forms = [...items.values()].filter(candidate => candidate.kind === "form" && candidate.name.endsWith(`#${validation.form}`));
    for (const form of forms) link(form.id, validation.id, "validates");
    if (!forms.length) unresolved.push({ from: validation.id, label: "validated-form", ref: validation.form });
  }
  for (const edge of pending) {
    const candidates = [edge.ref.replace(/\?.*$/, "")];
    const seen = new Set<string>();
    let found = false;
    for (const ref of candidates) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      candidates.push(...(forwards.get(ref) ?? []));
      const target = edge.kind === "screen" ? byScreenPath.get(ref) : stableId(edge.kind, ref);
      if (target && items.has(target)) {
        found = true;
        if (edge.kind === "screen" && ref === candidates[0]) directScreens.add(target);
        link(edge.from, target, edge.label);
      }
    }
    if (!found) unresolved.push({ from: edge.from, label: edge.label, ref: edge.ref });
  }
  for (const [action, type] of actionTypes) {
    const implementation = java.get(type);
    if (!implementation) {
      unresolved.push({ from: action, label: "implemented-by", ref: type });
      continue;
    }
    const imports = new Map([...implementation.text.matchAll(/\bimport\s+([\w.]+\.([\w$]+))\s*;/g)]
      .map(match => [match[2], match[1]]));
    const related = [implementation];
    for (const match of implementation.text.matchAll(/\bnew\s+([\w$.]*Cmd|[\w$.]*Command)\s*\(/g)) {
      const pkg = type.slice(0, type.lastIndexOf("."));
      const name = match[1]!;
      const command = java.get(imports.get(name) ?? name) ?? java.get(`${pkg}.${name}`);
      if (command && !related.includes(command)) related.push(command);
    }
    for (const { source, text } of related) {
      const entry = items.get(action)!;
      if (!entry.citations.some(citation => citation.path === source.path)) entry.citations.push({ path: source.path, line: 1 });
      errors(source, text, action);
      for (const match of text.matchAll(/\b([\w$]+Peer)\s*\./g)) {
        const name = match[1]!;
        const table = peers.get(name);
        if (table) link(action, table, "uses-table");
        else unresolved.push({ from: action, label: "uses-peer", ref: name });
      }
    }
  }
  const nodes = [...items.values()];
  const counts = Object.fromEntries(inventoryKinds.map(kind => [kind, nodes.filter(node => node.kind === kind).length]));
  const uniqueUnresolved = [...new Map(unresolved.map(edge => [JSON.stringify(edge), edge])).values()];
  const assigned = new Set(nodes.flatMap(node => node.citations.map(citation => citation.path)));
  const read = new Map(sources.map(source => [source.path, source.text]));
  const files = [...new Set(tracked)].sort().map(file => {
    const category = classifyLegacyFile(file, read.get(file));
    return { path: file, read: read.has(file), assigned: assigned.has(file),
      ...(category !== "unclassified" && { category }), ...(!read.has(file) && { unreadReason: category }) };
  });
  const acceptedScreens = new Set([...links.values()].filter(edge => edge.label === "renders").map(edge => edge.to));
  const jspStructure = new Map([...byScreenPath].flatMap(([file, id]) => {
    const role = structuralJsp.get(file);
    return role ? [[id, role] as const] : [];
  }));
  const screenClasses = nodes.filter(node => node.kind === "screen").map(node => ({
    id: node.id, classification: directScreens.has(node.id) ? "forward-target" :
      jspStructure.get(node.id) ?? (acceptedScreens.has(node.id) ? "forward-target" : "unlinked"),
  }));
  const errorClasses = nodes.filter(node => node.kind === "error").map(node => ({
    id: node.id, defined: defined.has(node.name), referencedInCode: referenced.has(node.name),
  }));
  const libraries = {
    imports: [...importsByName].sort(([left], [right]) => left.localeCompare(right, "en")).map(([name, usage]) =>
      ({ name, occurrences: usage.occurrences, files: [...usage.files].sort() })),
    jars: files.filter(file => /\.jar$/i.test(file.path)).map(file => file.path),
  };
  return { version: 1 as const, nodes, links: [...links.values()], counts, unresolved: uniqueUnresolved,
    encodings, files, libraries, screenClasses, errorClasses };
}
/** Describes the extracted items, links, and source coverage. */
export type LegacyInventory = ReturnType<typeof extractLegacyInventory> & { templateEngine?: "thymeleaf"; httpRoutes?: Record<string, { method: string; path: string }>;
  diagnostics?: InventoryDiagnostic[]; uiFrameworks?: { id: string; frameworks: UiFramework[] }[];
  projects?: { path: string; targetFramework?: string; outputType?: string }[] };
