// Implements legacy traceability.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import { scanLegacySql } from "../checks/legacy-embedded-sql.ts";
import { legacyValidation } from "../checks/legacy-validation.ts";
import { legacyJavaWriteSites } from "../checks/legacy-write-sites.ts";
import { writeJson } from "./fsutil.ts";

/** Finds the enclosing action node ID in a source file for a 1-based line number. */
export function enclosingAction(nodes: readonly { id: string; kind: string; citations: readonly { path: string; line: number }[] }[],
  filePath: string, line: number) {
  const actions = nodes.flatMap(node => node.kind === "action" ?
    node.citations.filter(cite => cite.path === filePath).map(cite => ({ id: node.id, line: cite.line })) : [])
    .sort((a, b) => a.line - b.line);
  return ([...actions].reverse().find(item => item.line <= line) ?? actions[0])?.id;
}

/** Record Legacy Traceability. */
export async function recordLegacyTraceability(runDir: string, sourceCommit: string, inventory: LegacyInventory,
  exclusions: readonly { path: string }[], reviewed = false, fullInventory = inventory) {
  const excluded = new Set(exclusions.map(item => item.path));
  const selectedIds = new Set(inventory.nodes.map(node => node.id));
  const source = path.join(runDir, "source");
  const included = inventory.files.filter(file => !excluded.has(file.path)).map(file => file.path);
  const ddlFiles = new Set([
    ...fullInventory.nodes.flatMap(node => node.kind === "table" ? node.citations.map(cite => cite.path) : []),
    ...inventory.nodes.flatMap(node => node.kind === "table" ? node.citations.map(cite => cite.path) : []),
  ]);
  const java = included.filter(file => /\.java$/i.test(file));
  const [writes, sql] = await Promise.all([
    legacyJavaWriteSites(source, java).catch(() => ({
      files: java.length, sites: [], skipped: java.map(path => ({ path, reason: "Java write-site scanner was unavailable." })),
    })),
    scanLegacySql(source, included.filter(file => !ddlFiles.has(file))),
  ]);
  const errorClasses = new Map(inventory.errorClasses.map(item => [item.id, item]));
  const unitsByPath = new Map<string, Set<string>>();
  for (const node of inventory.nodes) for (const citation of node.citations) {
    if (!unitsByPath.has(citation.path)) unitsByPath.set(citation.path, new Set());
    unitsByPath.get(citation.path)!.add(node.id);
  }
  const validation = await legacyValidation(source, unitsByPath, included);
  const obligations = [
    ...inventory.nodes.flatMap(node => node.kind !== "table" && node.kind !== "error" ? [] : [{
      id: node.id, kind: node.kind, name: node.name, source: node.citations,
      ...(node.kind === "error" && { classification: errorClasses.get(node.id) }),
      required: node.kind === "table" ? ["entity", "migration", "query-parity"] : ["source-trigger", "target-negative-or-boundary-test"],
    }]),
    ...[...writes.sites, ...sql.sites].flatMap(site => {
      const enclosing = enclosingAction(fullInventory.nodes, site.path, site.line);
      if (enclosing && !selectedIds.has(enclosing)) return [];
      return [{
        id: createHash("sha256").update(JSON.stringify(site)).digest("hex"),
        kind: "write-site" as const, source: site,
        candidateUnits: enclosing ? [enclosing] : [...unitsByPath.get(site.path) ?? []].sort(),
        required: ["legacy-call-chain", "target-write-counterpart", "database-diff"],
      }];
    }),
  ];
  const coverage = { discovered: obligations.length, mapped: 0,
    unmapped: obligations.map(item => ({ id: item.id, reason: "No independent source-to-target evidence." })),
    unscanned: [...writes.skipped, ...sql.skipped] };
  const payload = { version: 2, sourceCommit, obligations, coverage, validation };
  const contract = { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
  await writeJson(path.join(runDir, "inventory", reviewed ? "traceability-contract-reviewed.json" : "traceability-contract.json"), contract);
  return contract;
}

/** Describes legacy Traceability Contract. */
export type LegacyTraceabilityContract = Awaited<ReturnType<typeof recordLegacyTraceability>>;
