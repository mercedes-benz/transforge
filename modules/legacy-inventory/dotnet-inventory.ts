// Extracts a cited inventory from tracked .NET Framework 4.8 source files.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import { classifyLegacyFile } from "./file-coverage.ts";
import { csAttr, csAttrString, csOutline, csSimpleName, csStrings, type CsFile } from "./csharp-source.ts";
import { discoverActions } from "./dotnet-actions.ts";
import { dotnetDiagnostics } from "./dotnet-diagnostics.ts";
import { projectPrefix, razorLayout, uiFrameworks, uiLibraryName, viewCandidates, viewIndex, type UiFramework } from "./dotnet-razor.ts";
import { xmlElements } from "./dotnet-xml.ts";
import { inventoryKinds, type InventoryKind, type InventoryOptions, type LegacyInventory, type Source } from "./index.ts";

const annotations = new Set(["Required", "StringLength", "Range", "RegularExpression", "EmailAddress", "Compare", "MaxLength", "MinLength",
  "Phone", "Url", "CreditCard", "Remote"]);
const frameworkAssemblies = new Set(["System", "System.Core", "System.Data", "System.Xml", "System.Xml.Linq", "System.Net.Http", "System.Configuration",
  "System.Drawing", "System.Web", "System.Runtime.Serialization", "System.ComponentModel.DataAnnotations", "Microsoft.CSharp", "mscorlib"]);
const sqlStart = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|MERGE|WITH)\b/i;
const sqlTable = /\b(?:FROM|JOIN|INTO|UPDATE)\s+([\w.$"`[\]]+)/gi;
const sqlTables = (sql: string) => sqlStart.test(sql) ? [...sql.matchAll(sqlTable)].flatMap(match => {
  const name = match[1]!.replace(/["`[\]]/g, "").replace(/^dbo\./i, "").toUpperCase();
  return /^[A-Z_][\w$.]*$/.test(name) && !/^(?:SELECT|DUAL|SET|VALUES|ONLY|LATERAL)$/.test(name) &&
    !/EXTRACT\s*\(\s*\w+\s+$/i.test(sql.slice(0, match.index)) ? [name] : [];
}) : [];
const tableName = (value: string) => value.replace(/["`[\]]/g, "").replace(/^dbo\./i, "").toUpperCase();
const byPath = (a: Source, b: Source) => a.path.localeCompare(b.path, "en");
const nearest = (file: string, dirs: readonly string[]) =>
  dirs.filter(dir => !dir || file.startsWith(dir + "/")).sort((a, b) => b.length - a.length)[0];

/** Extracts domain items, links and findings with citations from .NET Framework sources. */
export function extractDotnetInventory(sources: readonly Source[], tracked: readonly string[], options: InventoryOptions): LegacyInventory {
  const sorted = [...sources].sort(byPath);
  const read = new Map(sorted.map(source => [source.path, source]));
  const nodes = new Map<string, LegacyInventory["nodes"][number]>();
  const links = new Map<string, LegacyInventory["links"][number]>();
  const unresolved: LegacyInventory["unresolved"] = [];
  const routes: NonNullable<LegacyInventory["httpRoutes"]> = {};
  const libraries = new Map<string, { files: Set<string>; occurrences: number }>();
  const encodings: LegacyInventory["encodings"] = [];
  const defined = new Set<string>(), referenced = new Set<string>();
  const cs = new Map<string, CsFile>();
  const node = (kind: InventoryKind, name: string, file: string, line: number) => {
    const id = `${kind}:${createHash("sha256").update(name).digest("hex")}`;
    if (!nodes.has(id)) nodes.set(id, { id, kind, name, citations: [] });
    cite(id, file, line);
    return id;
  };
  const cite = (id: string, file: string, line: number) => {
    const list = nodes.get(id)!.citations;
    if (!list.some(item => item.path === file && item.line === line)) list.push({ path: file, line });
  };
  const link = (from: string, to: string, label: string) => links.set(JSON.stringify([from, to, label]), { from, to, label });
  const library = (name: string, file: string) => {
    const usage = libraries.get(name) ?? { files: new Set<string>(), occurrences: 0 };
    usage.files.add(file); usage.occurrences++;
    libraries.set(name, usage);
  };
  const code = new RegExp(options.errorCode.source, options.errorCode.flags.replace(/[gy]/g, ""));
  const exchange = options.fileExchangePaths && new RegExp(options.fileExchangePaths.source, options.fileExchangePaths.flags.replace(/[gy]/g, ""));
  const withErrors = options.errorCode.source !== "(?!)";
  const projects: NonNullable<LegacyInventory["projects"]> = [];
  const projectDirs: string[] = [];
  const screens = new Map<string, string>(), screenFrameworks = new Map<string, UiFramework[]>(), layouts: string[] = [];
  const entities = new Map<string, string>(), tables = new Map<string, string>();
  const schedulers = new Map<string, string>();
  const batches: { id: string; dir: string }[] = [];
  const hosts: { path: string; text: string }[] = [];
  const crons: { file: string; line: number; at: number }[] = [];

  for (const { path: file, text } of sorted) {
    if (/\.cs$/i.test(file)) cs.set(file, csOutline(text));
    if (/\.svc$/i.test(file)) hosts.push({ path: file, text });
    if (exchange?.test(file)) { node("file-exchange", file, file, 1); encodings.push({ path: file, encoding: read.get(file)!.encoding }); }
    if (/\.cshtml$/i.test(file)) {
      screens.set(file, node("screen", file, file, 1));
      screenFrameworks.set(screens.get(file)!, uiFrameworks(text));
    }
    if (/\.csproj$/i.test(file)) {
      const elements = xmlElements(text);
      const value = (name: string) => elements.find(element => element.name === name);
      const output = value("OutputType");
      const framework = value("TargetFrameworkVersion") ?? value("TargetFramework") ?? value("TargetFrameworks");
      projectDirs.push(path.posix.dirname(file).replace(/^\.$/, ""));
      projects.push({ path: file, ...framework?.text && { targetFramework: framework.text }, ...output?.text && { outputType: output.text } });
      if (output?.text === "Exe") batches.push({ id: node("batch", file, file, output.line), dir: projectDirs.at(-1)! });
      for (const element of elements) {
        const name = element.name === "PackageReference" ? element.attrs.Include : element.name === "Reference" ? element.attrs.Include?.split(",")[0]!.trim() : undefined;
        if (name && !frameworkAssemblies.has(name)) library(name, file);
      }
    } else if (/(?:^|\/)packages\.config$/i.test(file)) {
      for (const element of xmlElements(text)) if (element.name === "package" && element.attrs.id) library(element.attrs.id, file);
    } else if (/\.hbm\.xml$/i.test(file)) {
      for (const element of xmlElements(text)) {
        if (!["class", "joined-subclass", "union-subclass"].includes(element.name) || !element.attrs.name) continue;
        const entity = element.attrs.name.split(",")[0]!.trim().split(".").at(-1)!;
        const name = tableName(element.attrs.table ?? entity);
        const id = node("table", name, file, element.line);
        tables.set(name, id); entities.set(entity, id);
      }
    } else if (/quartz[\w.-]*\.xml$/i.test(file)) {
      const elements = xmlElements(text);
      for (const element of elements) if (element.name === "name" && element.text && elements[element.parent]?.name === "job")
        node("scheduler", `${file}#${element.text}`, file, element.line);
    } else if (/\.resx$/i.test(file) && withErrors) {
      for (const element of xmlElements(text)) if (element.name === "data" && code.test(element.attrs.name ?? "")) {
        node("error", element.attrs.name!, file, element.line); defined.add(element.attrs.name!);
      }
    }
  }
  for (const [file, parsed] of cs) {
    for (const type of parsed.types) {
      const table = csAttr(type.attrs, "Table");
      if (table && csAttrString(table)) {
        const id = node("table", tableName(csAttrString(table)!), file, table.line);
        tables.set(tableName(csAttrString(table)!), id); entities.set(type.name, id);
      }
      if (type.kind === "class" && type.bases.includes("IJob")) schedulers.set(type.name, node("scheduler", type.qualified, file, type.line));
    }
    for (const { value, line } of csStrings(parsed.tokens)) for (const name of sqlTables(value)) tables.set(name, node("table", name, file, line));
    parsed.tokens.forEach((token, i) => {
      if (["WithCronSchedule", "CronSchedule"].includes(token.text) && parsed.tokens[i + 1]?.text === "(" && parsed.tokens[i + 2]?.kind === "str")
        crons.push({ file, line: token.line, at: i });
      if (token.text === "Main" && parsed.tokens[i + 1]?.text === "(" && parsed.tokens.slice(Math.max(0, i - 4), i).some(item => item.text === "static")) {
        const batch = batches.find(item => nearest(file, projectDirs) === item.dir);
        if (batch) cite(batch.id, file, token.line);
      }
      if (withErrors && token.kind === "str") for (const match of token.text.matchAll(/[a-zA-Z_][a-zA-Z0-9_]*/g)) if (code.test(match[0])) {
        node("error", match[0], file, token.line); referenced.add(match[0]);
      }
    });
  }
  for (const { file, line, at } of crons) {
    const tokens = cs.get(file)!.tokens;
    const creates = tokens.flatMap((token, i) => token.text === "Create" && tokens[i + 1]?.text === "<" && tokens[i + 2]?.kind === "id" ? [{ i, job: tokens[i + 2]!.text }] : []);
    const target = schedulers.get((creates.filter(item => item.i < at).at(-1) ?? creates[0])?.job ?? "");
    if (target) cite(target, file, line); else node("scheduler", `${file}:${line}`, file, line);
  }
  const forms = new Map<string, string[]>();
  for (const [file, parsed] of cs) for (const type of parsed.types) {
    const rules = type.props.filter(prop => prop.attrs.some(attr => annotations.has(attr.name)));
    if (type.kind !== "class" || !rules.length) continue;
    const form = node("form", `${file}#${type.name}`, file, type.line);
    forms.set(type.name, [...forms.get(type.name) ?? [], form]);
    for (const prop of rules) link(form, node("validation", `${file}#${type.name}.${prop.name}`, file, prop.line), "validates");
  }
  const actions = discoverActions(cs, hosts, projectDirs);
  const lookup = viewIndex([...screens.keys()]);
  for (const action of actions) {
    const id = node("action", action.name, action.file, action.line);
    for (const extra of action.extra) cite(id, extra.path, extra.line);
    if (action.route) routes[id] = action.route;
    if (action.unhosted) unresolved.push({ from: id, label: "hosted-by", ref: action.contract! });
    const form = action.method.params.map(param => forms.get(csSimpleName(param.type))).find(items => items?.length === 1);
    if (form) link(id, form[0]!, "uses-form");
    const body = action.body && cs.get(action.body.file);
    if (!body) continue;
    const tokens = body.tokens.slice(action.body!.method.body[0], action.body!.method.body[1] + 1);
    for (const { value } of csStrings(tokens)) for (const name of sqlTables(value)) if (tables.has(name)) link(id, tables.get(name)!, "uses-table");
    tokens.forEach((token, i) => {
      const entity = token.kind === "id" ? entities.get(token.text) : undefined;
      const before = tokens[i - 1]?.text;
      if (entity && (before === "<" || before === "new" || (before === "(" && tokens[i - 2]?.text === "typeof"))) link(id, entity, "uses-table");
      if (action.kind !== "mvc" || !["View", "PartialView"].includes(token.text) || tokens[i + 1]?.text !== "(" ||
          (before === "." && tokens[i - 2]?.text !== "this") || before === "new") return;
      const name = tokens[i + 2]?.kind === "str" && [",", ")"].includes(tokens[i + 3]?.text ?? "") ? tokens[i + 2]!.text : undefined;
      const candidates = viewCandidates(projectPrefix(action.file), action.controller, action.method.name, name);
      const target = candidates.map(lookup).find(Boolean);
      if (target) link(id, screens.get(target)!, "renders"); else unresolved.push({ from: id, label: "renders", ref: candidates[0]! });
    });
  }
  for (const [file] of screens) {
    const layout = razorLayout(read.get(file)!.text), views = file.search(/(?:^|\/)Views\//);
    const root = views < 0 ? "" : file.slice(0, views + (file[views] === "/" ? 1 : 0));
    const resolved = layout?.startsWith("~/") ? lookup(root + layout.slice(2)) : undefined;
    if (resolved) layouts.push(resolved);
  }
  const diagnostics = dotnetDiagnostics({ sources: sorted, cs, actions, tracked, submodules: options.submodules ?? [] });
  const items = [...nodes.values()];
  const rendered = new Set([...links.values()].filter(edge => edge.label === "renders").map(edge => edge.to));
  const layoutSet = new Set(layouts);
  const screenClasses = items.filter(item => item.kind === "screen").map(({ id, name }) => ({ id, classification:
    rendered.has(id) ? "forward-target" : /(?:^|\/)_Layout[^/]*\.cshtml$/i.test(name) || layoutSet.has(name) ? "layout" :
      /(?:^|\/)_[^/]*\.cshtml$/i.test(name) ? "fragment" : "unlinked" }));
  const assigned = new Set(items.flatMap(item => item.citations.map(citation => citation.path)));
  const files = [...new Set(tracked)].sort().map(file => {
    const category = classifyLegacyFile(file, read.get(file)?.text);
    return { path: file, read: read.has(file), assigned: assigned.has(file),
      ...(category !== "unclassified" && { category }), ...(!read.has(file) && { unreadReason: category }) };
  });
  for (const [file, id] of screens) for (const name of screenFrameworks.get(id)!) library(uiLibraryName[name], file);
  return { version: 1, nodes: items, links: [...links.values()], unresolved: [...new Map(unresolved.map(edge => [JSON.stringify(edge), edge])).values()],
    httpRoutes: routes, files, encodings, diagnostics, projects,
    errorClasses: items.filter(item => item.kind === "error").map(({ id, name }) => ({ id, defined: defined.has(name), referencedInCode: referenced.has(name) })),
    counts: Object.fromEntries(inventoryKinds.map(kind => [kind, items.filter(item => item.kind === kind).length])) as LegacyInventory["counts"],
    screenClasses, uiFrameworks: [...screenFrameworks].map(([id, frameworks]) => ({ id, frameworks })),
    libraries: { imports: [...libraries].sort(([a], [b]) => a.localeCompare(b, "en")).map(([name, usage]) =>
      ({ name, files: [...usage.files].sort(), occurrences: usage.occurrences })),
    jars: files.filter(file => /\.dll$/i.test(file.path)).map(file => file.path) } };
}
