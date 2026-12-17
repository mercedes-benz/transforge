// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { classifyLegacyFile } from "./file-coverage.ts";
import { inventoryKinds, type InventoryKind, type LegacyInventory, type Source } from "./index.ts";
import { laravelMigration, laravelRoutes, laravelView, literalViews, phpMethod, routeCalls, schemaCalls, upperIdentifier } from "./laravel-source.ts";
import { phpAt, phpLiteral, phpTokens } from "./php-source.ts";

export function extractLaravelInventory(sources: readonly Source[], tracked: readonly string[]): LegacyInventory {
  const sorted = [...sources].sort((a, b) => a.path.localeCompare(b.path, "en"));
  const read = new Map(sorted.map(source => [source.path, source]));
  const nodes = new Map<string, LegacyInventory["nodes"][number]>();
  const links: LegacyInventory["links"] = [], unresolved: LegacyInventory["unresolved"] = [];
  const routes: NonNullable<LegacyInventory["httpRoutes"]> = {};
  const libraries = new Map<string, string[]>();
  const tables = new Map<string, string>();
  const views = new Map<string, string[]>();
  const controllers = new Map<string, { source: Source; tokens: ReturnType<typeof phpTokens> }[]>();
  function node(kind: InventoryKind, name: string, file: string, line: number) {
    const id = kind + ":" + createHash("sha256").update(name).digest("hex");
    if (!nodes.has(id)) nodes.set(id, { id, kind, name, citations: [] });
    cite(id, file, line);
    return id;
  }
  function cite(id: string, path: string, line: number) {
    const citations = nodes.get(id)!.citations;
    if (!citations.some(item => item.path === path && item.line === line)) citations.push({ path, line });
  }
  for (const source of sorted) {
    const file = source.path;
    if (laravelView(file)) {
      const name = file.replace(/^.*?resources\/views\//, "").replace(/\.blade\.php$/, "").replaceAll("/", ".");
      views.set(name, [...views.get(name) ?? [], node("screen", file, file, 1)]);
    } else if (laravelMigration(file)) {
      for (const call of schemaCalls(phpMethod(phpTokens(source.text), "up") ?? [])) {
        const name = upperIdentifier(phpLiteral(call.args[0]?.[0]));
        if (!name || !["create", "table"].includes(call.name)) continue;
        tables.set(name, node("table", name, file, call.line));
      }
    } else if (/Controller\.php$/.test(file)) {
      const name = file.split("/").at(-1)!.slice(0, -4);
      controllers.set(name, [...controllers.get(name) ?? [], { source, tokens: phpTokens(source.text) }]);
    } else if (/(?:^|\/)composer\.json$/.test(file)) {
      const manifest: unknown = JSON.parse(source.text);
      if (manifest && typeof manifest === "object" && "require" in manifest && manifest.require &&
          typeof manifest.require === "object" && !Array.isArray(manifest.require)) {
        for (const name of Object.keys(manifest.require).sort()) if (/^[\w.-]+\/[\w.-]+$/.test(name))
          libraries.set(name, [...libraries.get(name) ?? [], file]);
      }
    }
  }
  for (const source of sorted) {
    if (laravelRoutes(source.path)) {
      for (const route of routeCalls(source.text)) {
        const id = node("action", `${source.path}#${route.method} ${route.path}:${route.line}`, source.path, route.line);
        routes[id] = { method: route.method, path: route.path };
        const viewNames = route.view ? [route.view] : [];
        if (route.handler?.[0]?.text === "[") {
          const delimiter = route.handler.findIndex((_, i) => phpAt(route.handler!, i, "::", "class", ","));
          const basename = route.handler[delimiter - 1]?.text;
          const method = phpLiteral(route.handler[delimiter + 3]);
          const candidates = basename ? controllers.get(basename) ?? [] : [];
          const controller = candidates.length === 1 ? candidates[0] : undefined;
          const body = controller && method && phpMethod(controller.tokens, method);
          if (controller && body) {
            cite(id, controller.source.path, body[0]?.line ?? 1);
            viewNames.push(...literalViews(body));
          } else unresolved.push({ from: id, label: "implemented-by", ref: `${basename ?? "?"}::${method ?? "?"}` });
        } else if (route.handler?.[0]?.text === "function") viewNames.push(...literalViews(route.handler));
        for (const name of new Set(viewNames)) {
          const targets = views.get(name) ?? [];
          if (targets.length === 1) links.push({ from: id, to: targets[0]!, label: "renders" });
          else unresolved.push({ from: id, label: "renders", ref: name });
        }
      }
    } else if (/\.php$/.test(source.path) && !laravelView(source.path) && !laravelMigration(source.path)) {
      const tokens = phpTokens(source.text);
      const model = tokens.findIndex((_, i) => phpAt(tokens, i, "extends", "Model"));
      if (model < 0) continue;
      const property = tokens.findIndex((_, i) => phpAt(tokens, i, "$table", "="));
      if (property < 0 || !phpAt(tokens, property + 3, ";")) continue;
      const table = upperIdentifier(phpLiteral(tokens[property + 2]));
      if (table && tables.has(table)) cite(tables.get(table)!, source.path, tokens[property]!.line);
    }
  }
  const items = [...nodes.values()];
  const assigned = new Set(items.flatMap(item => item.citations.map(citation => citation.path)));
  const rendered = new Set(links.map(link => link.to));
  const files = [...new Set(tracked)].sort().map(path => {
    const category = classifyLegacyFile(path, read.get(path)?.text);
    return { path, read: read.has(path), assigned: assigned.has(path),
      ...(category !== "unclassified" && { category }), ...(!read.has(path) && { unreadReason: category }) };
  });
  return { version: 1, nodes: items, links, unresolved, httpRoutes: routes, files, encodings: [], errorClasses: [],
    counts: Object.fromEntries(inventoryKinds.map(kind => [kind, items.filter(item => item.kind === kind).length])),
    screenClasses: items.filter(item => item.kind === "screen").map(({ id }) =>
      ({ id, classification: rendered.has(id) ? "forward-target" : "unlinked" })),
    libraries: { imports: [...libraries].sort(([a], [b]) => a.localeCompare(b, "en"))
      .map(([name, files]) => ({ name, files, occurrences: files.length })), jars: [] } };
}
