// Inventories a server-rendered Spring MVC application with Thymeleaf templates from its tracked sources.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { classifyLegacyFile } from "./file-coverage.ts";
import { inventoryKinds, type InventoryKind, type LegacyInventory, type Source } from "./index.ts";
import { parseJava, type JavaClass } from "./spring-java.ts";
import { buildDependencies, constraints, entityMappings, lineage, repositoryEntities, validatorRules } from "./spring-model.ts";
import { controllerRoutes, handlerTargets, isController, pathPattern, reachableMethods, writesBody } from "./spring-routes.ts";
import { sqlDialectFiles, sqlTables } from "./spring-sql.ts";
import { parseTemplate, templateName, type TemplateInfo } from "./thymeleaf.ts";

export type SpringMvcOptions = { sqlDialect?: string };

/** Extracts a cited inventory from a Spring MVC checkout. */
export function extractSpringMvcInventory(sources: readonly Source[], tracked: readonly string[], options: SpringMvcOptions = {}): LegacyInventory {
  const sorted = [...sources].sort((a, b) => a.path.localeCompare(b.path, "en"));
  const nodes = new Map<string, LegacyInventory["nodes"][number]>();
  const links = new Map<string, LegacyInventory["links"][number]>();
  const unresolved: LegacyInventory["unresolved"] = [];
  const httpRoutes: NonNullable<LegacyInventory["httpRoutes"]> = {};
  function cite(id: string, path: string, line: number) {
    const citations = nodes.get(id)!.citations;
    if (!citations.some(item => item.path === path && item.line === line)) citations.push({ path, line });
  }
  function node(kind: InventoryKind, name: string, file: string, line: number) {
    const id = `${kind}:${createHash("sha256").update(name).digest("hex")}`;
    if (!nodes.has(id)) nodes.set(id, { id, kind, name, citations: [] });
    cite(id, file, line);
    return id;
  }
  const link = (from: string, to: string, label: string) => links.set(JSON.stringify([from, to, label]), { from, to, label });

  const classes = new Map<string, JavaClass>();
  const templates = new Map<string, { id: string; file: string; info: TemplateInfo }>();
  for (const source of sorted) {
    if (/\.java$/i.test(source.path)) for (const cls of parseJava(source.path, source.text)) if (!classes.has(cls.name)) classes.set(cls.name, cls);
    const name = templateName(source.path);
    if (name) templates.set(name, { id: node("screen", source.path, source.path, 1), file: source.path, info: parseTemplate(source.text) });
  }
  const tables = new Map<string, string>();
  for (const file of sqlDialectFiles(sorted.map(source => source.path), options.sqlDialect ?? "postgres")) {
    const text = sorted.find(source => source.path === file)!.text;
    for (const table of sqlTables(text)) tables.set(table.name, node("table", table.name, file, table.line));
  }
  const entities = entityMappings(classes);
  const tableId = (name: string, file: string, line: number) => {
    const id = tables.get(name) ?? node("table", name, file, line);
    tables.set(name, id);
    cite(id, file, line);
    return id;
  };
  for (const entity of entities.values()) {
    tableId(entity.table, entity.cls.file, entity.cls.line);
    for (const join of entity.joinTables) tableId(join.name, join.file, join.annotation.line);
  }
  const repositories = repositoryEntities(classes);
  for (const [repository, entity] of repositories) {
    const cls = classes.get(repository)!;
    if (entities.has(entity)) cite(tableId(entities.get(entity)!.table, cls.file, cls.line), cls.file, cls.line);
  }
  const tablesOf = (entityName: string) => {
    const reached = new Set<string>([entityName]);
    for (const name of reached) for (const related of entities.get(name)?.related ?? []) reached.add(related);
    return [...reached].flatMap(name => entities.has(name) ? [entities.get(name)!.table, ...entities.get(name)!.joinTables.map(join => join.name)] : []);
  };

  const actionsByPattern: { id: string; verb: string; pattern: string }[] = [];
  const pending: { from: string; label: string; target: string }[] = [];
  const rendered = new Map<string, string[]>();
  const modelClasses = new Map<string, string>();
  for (const cls of classes.values()) if (isController(cls)) for (const method of cls.methods)
    if (method.annotations.some(item => item.name === "ModelAttribute") && method.returns && method.returns !== "void") {
      const attribute = method.annotations.find(item => item.name === "ModelAttribute")!;
      modelClasses.set(/"([\w]+)"/.exec(attribute.args)?.[1] ?? method.returns.replace(/<[\s\S]*$/, "").replace(/^\w/, c => c.toLowerCase()),
        method.returns.replace(/<[\s\S]*$/, "").trim());
    }
  for (const cls of classes.values()) {
    if (!isController(cls)) {
      for (const method of cls.methods) if (method.annotations.some(item => item.name === "Scheduled"))
        node("scheduler", `${cls.file}#${cls.name}.${method.name}`, cls.file, method.line);
      continue;
    }
    for (const route of controllerRoutes(cls)) {
      const { method, verb, path } = route;
      const id = node("action", `${cls.file}#${verb} ${path} ${cls.name}#${method.name}/${method.arity}`, cls.file, method.line);
      httpRoutes[id] = { method: verb, path };
      actionsByPattern.push({ id, verb, pattern: pathPattern(path) });
      if (!writesBody(cls, method)) {
        const targets = handlerTargets(cls, method);
        for (const view of targets.views) {
          const screen = templates.get(view);
          if (screen) { link(id, screen.id, "renders"); rendered.set(view, [...rendered.get(view) ?? [], id]); }
          else unresolved.push({ from: id, label: "renders", ref: view });
        }
        for (const target of targets.redirects) pending.push({ from: id, label: "redirects-to", target });
        for (const target of targets.forwards) pending.push({ from: id, label: "forwards-to", target });
      }
      const fields = new Map(lineage(cls, classes).flatMap(item => item.fields).map(field => [field.name, field.type]));
      const body = reachableMethods(cls, method).map(item => item.body).join("\n").replace(/"(?:\\.|[^"\\])*"/g, '""');
      for (const [field, type] of fields) {
        const target = repositories.get(type.replace(/<[\s\S]*$/, "").trim());
        if (target && new RegExp(`\\b${field}\\b`).test(body)) for (const table of tablesOf(target)) if (tables.has(table)) link(id, tables.get(table)!, "uses-table");
      }
    }
  }
  for (const edge of pending) {
    const dynamic = edge.target.replace(/\{\}/g, "{x}");
    const wanted = pathPattern(dynamic);
    const targets = actionsByPattern.filter(item => item.verb === "GET" && item.pattern === wanted);
    if (targets.length) for (const target of targets) link(edge.from, target.id, edge.label);
    else unresolved.push({ from: edge.from, label: edge.label, ref: edge.target });
  }

  const validators = [...classes.values()].flatMap(cls => {
    const source = sorted.find(item => item.path === cls.file)?.text ?? "";
    const rules = validatorRules(cls, source);
    return rules ? [{ cls, ...rules }] : [];
  });
  const fragmentOwners = new Set<string>();
  for (const [name, template] of templates) {
    for (const reference of template.info.references) {
      const target = templates.get(reference.template);
      if (target && reference.template !== name) { link(template.id, target.id, "uses-fragment"); fragmentOwners.add(reference.template); }
    }
    for (const form of template.info.forms) {
      if (!form.object && !form.action) continue;
      const fields = new Set(form.fields);
      const capital = form.object?.replace(/^\w/, c => c.toUpperCase());
      const model = (form.object && modelClasses.get(form.object)) || (capital && classes.has(capital) ? capital : undefined);
      const id = node("form", `${template.file}#${form.object ?? "form"}[${form.fields.join(",")}]`, template.file, form.line);
      link(template.id, id, "has-form");
      const modelClass = model ? classes.get(model) : undefined;
      if (modelClass) {
        cite(id, modelClass.file, modelClass.line);
        for (const rule of constraints(modelClass, classes, fields)) {
          const validation = node("validation", `${rule.owner.file}#${rule.owner.name}.${rule.field}:${rule.annotation.name}`, rule.owner.file, rule.annotation.line);
          link(id, validation, "validates");
        }
        for (const validator of validators) if (lineage(modelClass, classes).some(item => item.name === validator.model))
          for (const rule of validator.rules) link(id, node("validation", `${validator.cls.file}#${validator.model}.${rule.field}:validator`, validator.cls.file, rule.line), "validates");
      }
      const targetPath = form.action ? pathPattern(form.action) : undefined;
      for (const page of rendered.get(name) ?? []) {
        const pagePattern = actionsByPattern.find(item => item.id === page)?.pattern;
        for (const action of actionsByPattern) if (action.verb === form.method && action.pattern === (targetPath ?? pagePattern)) link(action.id, id, "uses-form");
      }
      if (!rendered.get(name)?.length && targetPath) for (const action of actionsByPattern)
        if (action.verb === form.method && action.pattern === targetPath) link(action.id, id, "uses-form");
    }
  }
  const bundles = sorted.filter(source => /(?:^|\/)messages\/messages\.properties$/.test(source.path));
  for (const template of templates.values()) if (template.info.messageKeys) for (const bundle of bundles) cite(template.id, bundle.path, 1);
  const libraries = new Map<string, string[]>();
  for (const source of sorted) if (/(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(source.path))
    for (const name of buildDependencies(source.path, source.text)) libraries.set(name, [...libraries.get(name) ?? [], source.path]);

  const items = [...nodes.values()];
  const read = new Map(sorted.map(source => [source.path, source]));
  const assigned = new Set(items.flatMap(item => item.citations.map(citation => citation.path)));
  const files = [...new Set(tracked)].sort().map(path => {
    const category = classifyLegacyFile(path, read.get(path)?.text);
    return { path, read: read.has(path), assigned: assigned.has(path),
      ...(category !== "unclassified" && { category }), ...(!read.has(path) && { unreadReason: category }) };
  });
  const renderedScreens = new Set([...links.values()].filter(edge => edge.label === "renders").map(edge => edge.to));
  const screenClasses = items.filter(item => item.kind === "screen").map(({ id }) => {
    const entry = [...templates.entries()].find(([, template]) => template.id === id)!;
    const fragments = entry[1].info.fragments;
    return { id, classification: renderedScreens.has(id) ? "forward-target" :
      fragments.some(item => item.onRoot) ? "layout" : fragments.length || fragmentOwners.has(entry[0]) ? "fragment" : "unlinked" };
  });
  return { version: 1, nodes: items, links: [...links.values()], unresolved, httpRoutes, files, encodings: [], errorClasses: [],
    counts: Object.fromEntries(inventoryKinds.map(kind => [kind, items.filter(item => item.kind === kind).length])) as LegacyInventory["counts"],
    screenClasses, templateEngine: "thymeleaf",
    libraries: { imports: [...libraries].sort(([a], [b]) => a.localeCompare(b, "en")).map(([name, paths]) => ({ name, files: paths, occurrences: paths.length })), jars: [] } };
}
