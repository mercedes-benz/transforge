// Implements legacy replay draft.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import { readLegacyText } from "../checks/legacy-sql.ts";
import { laravelView } from "../../modules/legacy-inventory/laravel-source.ts";
import { screenPath } from "../project/parity-schema.ts";
import { jspCandidates } from "./legacy-replay-hints.ts";
import { isThymeleafTemplate, thymeleafHints } from "./legacy-thymeleaf-hints.ts";
import type { LegacyEntryPoints } from "./legacy-entry-points.ts";
import { discoveryPath } from "./legacy-replay-allowlist.ts";

function actionRoute(name: string) {
  const route = name.slice(name.lastIndexOf("#") + 1);
  if (/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(route)) return route;
}

const maxBladeDependencyDepth = 16;

function bladeHints(file: string, content: string) {
  const markup = content.replace(/\{\{--[\s\S]*?--\}\}|<!--[\s\S]*?-->/g, "");
  const prefix = file.slice(0, file.lastIndexOf("resources/views/") + "resources/views/".length);
  const dependencies = [...markup.matchAll(/(?<!@)@(?:extends|include|component)\s*\(\s*(['"])([\w-]+(?:[./][\w-]+)*)\1\s*(?=[,)])/g)]
    .map(match => prefix + match[2]!.replaceAll(".", "/") + ".blade.php");
  const anchors = [...markup.matchAll(/<[a-z][^<>]*?\s+id\s*=\s*(['"])([A-Za-z][A-Za-z0-9_-]{0,79})\1/gi)]
    .map(match => "#" + match[2]);
  return { dependencies, anchors };
}

function razorHints(file: string, content: string) {
  const markup = content.replace(/@\*[\s\S]*?\*@|<!--[\s\S]*?-->/g, "");
  const views = file.search(/(?:^|\/)Views\//);
  const root = views < 0 ? "" : file.slice(0, views + (file[views] === "/" ? 1 : 0));
  const shared = (name: string) => name.startsWith("~/") ? [root + name.slice(2)] :
    [path.posix.join(path.posix.dirname(file), name + ".cshtml"), `${root}Views/Shared/${name}.cshtml`];
  const dependencies = [
    ...[...markup.matchAll(/\bLayout\s*=\s*"(~\/[^"]+\.cshtml)"/g)].flatMap(match => shared(match[1]!)),
    ...[...markup.matchAll(/\b(?:Html\.(?:Render)?Partial(?:Async)?|RenderPage)\(\s*"([^"]+)"/g)].flatMap(match => shared(match[1]!)),
  ];
  return { dependencies, anchors: bladeHints(file, markup).anchors };
}

function bladeAnchors(file: string, templates: ReadonlyMap<string, ReturnType<typeof bladeHints>>) {
  const queue = [{ file, depth: 0 }];
  const seen = new Set([file]);
  const anchors = new Set<string>();
  for (const item of queue) {
    const template = templates.get(item.file);
    if (!template) continue;
    for (const anchor of template.anchors) anchors.add(anchor);
    if (item.depth >= maxBladeDependencyDepth) continue;
    for (const dependency of template.dependencies) {
      if (seen.has(dependency) || !templates.has(dependency)) continue;
      seen.add(dependency);
      queue.push({ file: dependency, depth: item.depth + 1 });
    }
  }
  return [...anchors].sort();
}

/** Returns legacy Replay Draft. */
export async function legacyReplayDraft(root: string, inventory: LegacyInventory, entry: LegacyEntryPoints,
  readOnlyPaths: readonly string[], bladeFiles = inventory.files) {
  const nodes = new Map(inventory.nodes.map(node => [node.id, node]));
  const paths = [...new Set(readOnlyPaths.filter(value => screenPath.safeParse(value).success))].sort();
  const match = (path: string, route: string) => {
    const base = path.split("?")[0]!;
    const suffix = route + ".do";
    return base.endsWith(suffix) ? base.slice(0, -suffix.length) : undefined;
  };
  const routes = entry.actions.map(item => {
    if (inventory.httpRoutes) return;
    const source = nodes.get(item.unit);
    return source && actionRoute(source.name);
  });
  const contextPrefixes = new Set(paths.flatMap(path => routes.flatMap(route => {
    const prefix = route && match(path, route);
    return prefix === undefined ? [] : [prefix];
  })));
  const normalized = (path: string) => path.split("?")[0]!.replace(/\/$/, "");
  const templateMatches = (template: string, path: string) => {
    const wanted = normalized(path).split("/"), parts = normalized(template).split("/");
    return wanted.length === parts.length && parts.every((part, at) => /^\{[A-Za-z_]\w*\}$/.test(part) ? wanted[at] !== "" : part === wanted[at]);
  };
  const exactActions = new Map(paths.map(path => {
    const gets = entry.actions.filter(item => inventory.httpRoutes?.[item.unit]?.method === "GET");
    const literal = gets.filter(item => normalized(path) === normalized(inventory.httpRoutes![item.unit]!.path));
    return [path, entry.actions.filter((item, index) => {
      if (!inventory.httpRoutes?.[item.unit]) return routes[index] && match(path, routes[index]!) !== undefined;
      return (literal.length ? literal : gets.filter(get => templateMatches(inventory.httpRoutes![get.unit]!.path, path))).includes(item);
    }).map(item => item.unit)];
  }));
  const razor = inventory.projects !== undefined, thymeleaf = inventory.templateEngine === "thymeleaf";
  const fileNames = (inventory.httpRoutes ? bladeFiles : inventory.files)
    .filter(file => file.read && (inventory.httpRoutes ? thymeleaf ? isThymeleafTemplate(file.path) : razor ? /\.cshtml$/i.test(file.path) : laravelView(file.path) : /\.jspx?$/i.test(file.path))).map(file => file.path);
  const jsp = new Map<string, ReturnType<typeof jspCandidates>>();
  const blade = new Map<string, ReturnType<typeof bladeHints>>();
  const unread: string[] = [];
  for (const file of [...new Set(fileNames)].sort()) {
    try {
      const content = await readLegacyText(root, file);
      if (inventory.httpRoutes) blade.set(file, thymeleaf ? thymeleafHints(file, content) : razor ? razorHints(file, content) : bladeHints(file, content));
      else jsp.set(file, jspCandidates(content));
    }
    catch { unread.push(file); }
  }
  const forwardScreens = new Set(entry.screens.map(item => item.unit));
  const forwards = new Map<string, Set<string>>();
  for (const link of inventory.links) if (link.label === "renders" && forwardScreens.has(link.to)) {
    const ids = forwards.get(link.from) ?? new Set<string>();
    ids.add(link.to);
    forwards.set(link.from, ids);
  }
  const candidates = entry.actions.map((item, index) => {
    const route = routes[index];
    const source = nodes.get(item.unit);
    const linkHints = route ? [...jsp].flatMap(([file, hints]) => hints.links
      .filter(hint => hint.path === route + ".do" || [...contextPrefixes].some(prefix => hint.path === prefix + route + ".do"))
      .map(hint => ({ file, ...hint }))) : [];
    const proposed = [
      ...paths.filter(path => exactActions.get(path)?.length === 1 && exactActions.get(path)?.[0] === item.unit),
      ...linkHints.flatMap(hint => hint.path === route + ".do" && contextPrefixes.size
        ? [...contextPrefixes].map(prefix => prefix + hint.request) : [hint.request]),
      ...(route && !linkHints.length ? [...contextPrefixes].map(prefix => prefix + route + ".do") : []),
    ];
    return { id: item.unit, source: source?.citations ?? [], strutsPath: route ?? null, targetApiRoute: item.api.route,
      forwardScreenIds: [...forwards.get(item.unit) ?? []].sort(),
      linkHints: linkHints.map(({ file, path, line }) => ({ file, path, line })),
      proposedDiscoveryPaths: [...new Set(proposed.filter(value => discoveryPath.safeParse(value).success))].sort(),
      replay: null };
  });
  const occurrences = new Map<string, number>();
  for (const row of candidates) for (const value of row.proposedDiscoveryPaths) occurrences.set(value, (occurrences.get(value) ?? 0) + 1);
  const actions = candidates.map(row => ({
    ...row, proposedDiscoveryPaths: row.proposedDiscoveryPaths.filter(value => occurrences.get(value) === 1),
  }));
  const screens = entry.screens.map(item => {
    const source = nodes.get(item.unit);
    return { id: item.unit, source: source?.citations ?? [],
      fromActionIds: actions.filter(action => action.forwardScreenIds.includes(item.unit)).map(action => action.id),
      staticAnchors: inventory.httpRoutes ? bladeAnchors(source?.name ?? "", blade) : jsp.get(source?.name ?? "")?.anchors ?? [],
      targetRoute: null, replay: null };
  });
  const payload = { version: 1 as const, sourceCommit: entry.sourceCommit, entryPointSha256: entry.sha256,
    actions, screens, unread, blocking: [...actions.map(item => item.id), ...screens.map(item => item.id)] };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}
