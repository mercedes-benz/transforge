// Implements legacy replay draft.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import { readLegacyText } from "../checks/legacy-sql.ts";
import { screenPath } from "../project/parity-schema.ts";
import { jspCandidates } from "./legacy-replay-hints.ts";
import type { LegacyEntryPoints } from "./legacy-entry-points.ts";
import { discoveryPath } from "./legacy-replay-allowlist.ts";

function actionRoute(name: string) {
  const route = name.slice(name.lastIndexOf("#") + 1);
  if (/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(route)) return route;
}

/** Returns legacy Replay Draft. */
export async function legacyReplayDraft(root: string, inventory: LegacyInventory, entry: LegacyEntryPoints,
  readOnlyPaths: readonly string[]) {
  const nodes = new Map(inventory.nodes.map(node => [node.id, node]));
  const paths = [...new Set(readOnlyPaths.filter(value => screenPath.safeParse(value).success))].sort();
  const match = (path: string, route: string) => {
    const base = path.split("?")[0]!;
    const suffix = route + ".do";
    return base.endsWith(suffix) ? base.slice(0, -suffix.length) : undefined;
  };
  const routes = entry.actions.map(item => {
    const source = nodes.get(item.unit);
    return source && actionRoute(source.name);
  });
  const contextPrefixes = new Set(paths.flatMap(path => routes.flatMap(route => {
    const prefix = route && match(path, route);
    return prefix === undefined ? [] : [prefix];
  })));
  const exactActions = new Map(paths.map(path => [path,
    entry.actions.filter((_, index) => routes[index] && match(path, routes[index]!) !== undefined).map(item => item.unit)]));
  const fileNames = inventory.files.filter(file => file.read && /\.jspx?$/i.test(file.path)).map(file => file.path);
  const jsp = new Map<string, ReturnType<typeof jspCandidates>>();
  const unread: string[] = [];
  for (const file of [...new Set(fileNames)].sort()) {
    try { jsp.set(file, jspCandidates(await readLegacyText(root, file))); }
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
      staticAnchors: jsp.get(source?.name ?? "")?.anchors ?? [], targetRoute: null, replay: null };
  });
  const payload = { version: 1 as const, sourceCommit: entry.sourceCommit, entryPointSha256: entry.sha256,
    actions, screens, unread, blocking: [...actions.map(item => item.id), ...screens.map(item => item.id)] };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}
