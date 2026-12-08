// Implements crossref.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Describes category Options. */
export interface CategoryOptions { minLinkedRooms?: number; tileTypeMask?: number }
/** Verified outputs of other categories, keyed by role: art frames, a graph (tiles), animation sequences. */
export interface Peers { frames?: unknown; tiles?: unknown; sequences?: unknown }
/** Describes cross Result. */
export interface CrossResult { problems: string[]; counts: Record<string, number> }

const list = (value: unknown, key: string): Record<string, unknown>[] => ((value as Record<string, unknown> | undefined)?.[key] ?? []) as Record<string, unknown>[];
const frameIds = (peers: Peers) => new Set(list(peers.frames, "frames").map(frame => String(frame.id)));
const tileValue = (value: unknown) => typeof value === "string" ? Number(value) : typeof value === "number" ? value : Number.NaN;
const sample = (items: string[]) => items.slice(0, 6).join(", ") + (items.length > 6 ? `, ... (${items.length} total)` : "");

/** Cross-category checks that need other verified outputs; graph checks need none. */
export function crossCheck(data: Record<string, unknown>, options: CategoryOptions, peers: Peers): CrossResult {
  const out: CrossResult = { problems: [], counts: {} };
  if (data.kind === "graph") {
    const nodes = new Set(list(data, "nodes").map(node => String(node.id)));
    const links = list(data, "links");
    const dangling = links.filter(link => !nodes.has(String(link.from)) || !nodes.has(String(link.to))).map(link => `${String(link.from)}->${String(link.to)}`);
    if (dangling.length) out.problems.push(`Links name rooms that do not exist: ${sample(dangling)}.`);
    const linked = new Set(links.flatMap(link => [String(link.from), String(link.to)]).filter(id => nodes.has(id)));
    out.counts.linkedRooms = linked.size;
    out.counts.links = links.length;
    if (options.minLinkedRooms && linked.size < options.minLinkedRooms)
      out.problems.push(`Only ${linked.size} rooms are linked; the level map must link at least ${options.minLinkedRooms}. Decode the per-room left/right/up/down links from the level's map table.`);
  }
  if (data.kind === "composition") {
    const frames = frameIds(peers);
    if (!frames.size) out.problems.push("The composition needs the verified art category to resolve frame ids.");
    const pieces = list(data, "pieces");
    const missing = pieces.flatMap(piece => list(piece, "layers").map(layer => String(layer.frameId)).filter(id => !frames.has(id)));
    if (missing.length) out.problems.push(`Composition layers name frame ids that are not in the salvaged art: ${sample([...new Set(missing)])}.`);
    const have = new Set(pieces.map(piece => tileValue(piece.id)));
    const used = new Set<number>();
    for (const room of list(peers.tiles, "nodes")) for (const tile of ((room.data as { tiles?: unknown[] } | undefined)?.tiles ?? []).flat()) {
      const value = tileValue(tile);
      if (!Number.isNaN(value)) used.add(options.tileTypeMask ? value & options.tileTypeMask : value);
    }
    const uncovered = [...used].filter(value => !have.has(value)).sort((a, b) => a - b).map(value => `0x${value.toString(16).padStart(2, "0")}`);
    if (uncovered.length) out.problems.push(`Tile types used by the salvaged levels have no composition piece (add an entry or an explicit unknown): ${sample(uncovered)}. Piece ids must be the tile code in hex like 0x01${options.tileTypeMask ? ` (tile codes are reduced with mask ${options.tileTypeMask})` : ""}.`);
    out.counts.pieces = pieces.length;
    out.counts.tileTypesUsed = used.size;
  }
  if (data.kind === "framemap") {
    const frames = frameIds(peers);
    const rows = list(data, "frames");
    const bad = rows.filter(row => row.frameId !== null && !frames.has(String(row.frameId))).map(row => `${String(row.ref)}->${String(row.frameId)}`);
    if (bad.length) out.problems.push(`Frame map entries name art frames that do not exist: ${sample(bad)}.`);
    const mapped = new Set<string>(), duplicates = new Set<string>();
    for (const row of rows) {
      const ref = String(row.ref);
      if (mapped.has(ref)) duplicates.add(ref);
      mapped.add(ref);
    }
    if (duplicates.size) out.problems.push(`Frame map entries repeat animation refs: ${sample([...duplicates])}.`);
    const refs = new Set(list(peers.sequences, "sequences").flatMap(sequence => list(sequence, "frames").map(frame => String(frame.ref))));
    const unmapped = [...refs].filter(ref => !mapped.has(ref));
    if (unmapped.length) out.problems.push(`Animation frame refs with no frame map entry (map each to an art frame id or an explicit unknown): ${sample(unmapped)}.`);
    out.counts.entries = rows.length;
    out.counts.refsInAnimation = refs.size;
    out.counts.coveragePercent = refs.size ? Math.round(100 * (refs.size - unmapped.length) / refs.size) : 100;
  }
  return out;
}
