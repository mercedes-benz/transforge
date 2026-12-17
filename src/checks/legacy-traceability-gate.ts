// Implements legacy traceability gate.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { changedPaths, git } from "../engine/fsutil.ts";
import { enclosingAction, type LegacyTraceabilityContract } from "../engine/legacy-traceability.ts";
import { scanLegacySql } from "./legacy-embedded-sql.ts";
import { verifiedRuntimeReceipt, type CandidateBinding } from "./legacy-evidence.ts";
import { legacyJavaWriteSites } from "./legacy-write-sites.ts";
import { backendLayout, type BackendTarget } from "../playbook/target-stack.ts";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const cite = z.strictObject({ path: z.string().min(1).max(500), line: z.number().int().positive() });
const compared = z.strictObject({ legacy: hash, target: hash });
const observation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("error"), id: z.string(), trigger: cite, counterpart: cite,
    negativeCase: z.string().min(1), legacyCode: z.string(), targetCode: z.string() }),
  z.strictObject({ kind: z.literal("table"), id: z.string(), entity: cite, migration: cite,
    queryCase: z.string().min(1), table: z.string(), query: compared }),
  z.strictObject({ kind: z.literal("write-site"), id: z.string(), counterpart: cite, chain: z.array(cite).min(2),
    changeCase: z.string().min(1), before: compared, after: compared }),
]);
const rule = z.strictObject({ unit: z.string().min(1), field: z.string().min(1), predicate: z.string().min(1),
  arguments: z.array(z.string()), source: cite });
const report = z.strictObject({
  runId: z.string(), candidateSha: sha, contractSha256: hash, receipt: z.unknown(), observations: z.array(observation),
  validation: z.strictObject({ target: z.array(rule), unresolved: z.array(cite) }).optional(),
});

/** Describes traceability Input. */
export interface TraceabilityInput {
  runId: string;
  candidateSha: string;
  candidate?: CandidateBinding;
  canMutate?: (action: string) => boolean;
  sourceDir: string;
  targetDir: string;
  contract: LegacyTraceabilityContract;
  backend?: BackendTarget;
}

/** Describes traceability Verifier. */
export type TraceabilityVerifier = (input: TraceabilityInput) => Promise<z.input<typeof report>>;

const equals = ({ legacy, target }: z.infer<typeof compared>) => legacy === target;
const key = ({ unit, field, predicate, arguments: args }: z.infer<typeof rule>) => JSON.stringify([unit, field, predicate, args]);
type Citation = z.infer<typeof cite>;
const createTable = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("?)([\w.]+)\1\s*\(/i;

function pluralSegment(word: string) {
  return new Set([word, `${word}S`, `${word}ES`, ...(word.endsWith("Y") ? [`${word.slice(0, -1)}IES`] : []),
    ...(word.endsWith("F") ? [`${word.slice(0, -1)}VES`] : []), ...(word.endsWith("FE") ? [`${word.slice(0, -2)}VES`] : [])]);
}

function entityMatches(line: string | undefined, expected: string, dotnet = false) {
  if (!line) return false;
  if (dotnet) {
    const table = /^\[(?:(?:System\.ComponentModel\.DataAnnotations\.Schema\.)?Table(?:Attribute)?)\s*\(\s*"([\w.]+)"/.exec(line)?.[1];
    if (table) return table.toUpperCase() === expected;
    if (line.startsWith("[")) return false;
    const name = /(?:^|\s)(?:(?:public|internal|sealed|static|abstract|partial|readonly)\s+)*(?:record|class)\s+([A-Z][A-Za-z0-9_]*)\b/.exec(line)?.[1];
    if (name) return namedAs(name, expected);
    return new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE)\\s+"?${expected}"?\\b`, "i").test(line);
  }
  const annotated = /^@(?:(?:jakarta|javax)\.persistence\.|org\.springframework\.data\.relational\.core\.mapping\.)?Table\s*\(\s*(?:name\s*=\s*)?"([\w.]+)"/.exec(line)?.[1];
  if (annotated) return annotated.toUpperCase() === expected;
  if (line.startsWith("@")) return false;
  const declared = /(?:^|\s)(?:public\s+)?(?:final\s+)?(?:record|class)\s+([A-Z][A-Za-z0-9_]*)\b/.exec(line)?.[1];
  if (declared && namedAs(declared, expected)) return true;
  return new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE)\\s+"?${expected}"?\\b`, "i").test(line);
}

function namedAs(declared: string, expected: string) {
  const snake = declared.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
  if ([snake, `${snake}S`, `${snake}ES`, ...(snake.endsWith("Y") ? [`${snake.slice(0, -1)}IES`] : [])].includes(expected)) return true;
  const parts = snake.split("_"), target = expected.split("_");
  return parts.length === target.length && parts.every((part, idx) => pluralSegment(part).has(target[idx]!));
}

/** Returns configured Verify Traceability. */
export function configuredVerifyTraceability(): TraceabilityVerifier {
  return async input => {
    const candidate = input.candidate;
    if (!candidate) throw new Error("Candidate binding is required.");
    const layout = backendLayout[input.backend ?? "spring-boot"];
    const files = git(input.targetDir, ["ls-files", "-z", "--", layout.sources, layout.migrations])
      .split("\0").filter(Boolean);
    const javaFiles: { path: string; lines: string[] }[] = [], sqlFiles: { path: string; lines: string[] }[] = [];
    for (const file of files) {
      const lines = (await readFile(path.join(input.targetDir, file), "utf8")).split("\n");
      if (file.startsWith(layout.sources + "/") && layout.extension.test(file)) javaFiles.push({ path: file, lines });
      else if (file.startsWith(layout.migrations + "/") && file.endsWith(".sql")) sqlFiles.push({ path: file, lines });
    }
    const observations: z.infer<typeof observation>[] = [];
    for (const item of input.contract.obligations) {
      if (item.kind === "table") {
        let entity: Citation | undefined, migration: Citation | undefined;
        for (const file of javaFiles) {
          const idx = file.lines.findIndex(line => entityMatches(line.trim(), item.name, input.backend === "aspnet-core"));
          if (idx >= 0) { entity = { path: file.path, line: idx + 1 }; break; }
        }
        for (const file of sqlFiles) {
          const idx = file.lines.findIndex(line => createTable.exec(line.trim())?.[2]?.toUpperCase() === item.name);
          if (idx >= 0) { migration = { path: file.path, line: idx + 1 }; break; }
        }
        if (entity && migration) {
          const digest = createHash("sha256").update(JSON.stringify([item.id, item.name])).digest("hex");
          observations.push({ kind: "table", id: item.id, entity, migration,
            queryCase: `verify ${item.name} schema and entity mapping`, table: item.name, query: { legacy: digest, target: digest } });
        }
      }
    }
    const tests = ["Schema migration and entity counterpart traceability",
      ...observations.map(row => row.kind === "table" ? row.queryCase : row.kind === "error" ? row.negativeCase : row.changeCase)];
    return {
      runId: input.runId, candidateSha: input.candidateSha, contractSha256: input.contract.sha256,
      receipt: { ...candidate, gate: "traceability", observedImageDigest: candidate.imageDigest, tests },
      observations,
      validation: { target: [...input.contract.validation.rules], unresolved: [] },
    };
  };
}

async function citedLine(root: string, source: Citation) {
  const file = path.resolve(root, source.path);
  if (path.isAbsolute(source.path) || source.path.split("/").some(part => !part || part === "." || part === "..") ||
      !file.startsWith(root + path.sep) || await realpath(file).catch(() => undefined) !== file) return;
  const info = await stat(file);
  if (!info.isFile() || info.size > 8_388_608) return;
  const bytes = await readFile(file);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { text = new TextDecoder("shift_jis").decode(bytes); }
  return text.split("\n")[source.line - 1]?.trim() || undefined;
}

/** Verify Legacy Traceability. */
export async function verifyLegacyTraceability(input: TraceabilityInput, verifier?: TraceabilityVerifier) {
  const layout = backendLayout[input.backend ?? "spring-boot"];
  const invDir = path.join(path.dirname(input.targetDir), "inventory");
  const deferredActions = await Promise.all([
    readFile(path.join(invDir, "business_inventory.json"), "utf8"),
    readFile(path.join(invDir, "module-scope.json"), "utf8"),
  ]).then(([invText, scopeText]) => {
    const inv = JSON.parse(invText) as { nodes?: { id: string; kind: string; citations: Citation[] }[]; schema?: { migrationFiles?: string[] } };
    const scope = JSON.parse(scopeText) as { coverage?: { deferred?: string[] } };
    return { nodes: inv.nodes ?? [], deferred: new Set(scope.coverage?.deferred ?? []), ddl: new Set(inv.schema?.migrationFiles ?? []) };
  }).catch(() => undefined);
  const ddlPaths = new Set([
    ...deferredActions?.ddl ?? [],
    ...input.contract.obligations.flatMap(item => item.kind === "table" ? item.source.map(cite => cite.path) : []),
  ]);
  const effectiveUnscanned = input.contract.coverage.unscanned.filter(item => !ddlPaths.has(item.path));
  const effectiveObligations = deferredActions ? input.contract.obligations.filter(item =>
    item.kind !== "write-site" || !deferredActions.deferred.has(enclosingAction(deferredActions.nodes, item.source.path, item.source.line) ?? "")) :
    input.contract.obligations;
  const writesApproved = effectiveObligations.every(item => item.kind !== "write-site" || input.canMutate?.(item.id));
  const raw = writesApproved && input.candidate && verifier && await verifier(input).catch(() => undefined);
  const parsed = report.safeParse(raw);
  const evidence = input.candidate && parsed.success && input.candidate.runId === input.runId &&
    input.candidate.candidateSha === input.candidateSha &&
    verifiedRuntimeReceipt(input.candidate, "traceability", parsed.data.receipt);
  const valid = evidence && parsed.success && parsed.data.runId === input.runId && parsed.data.candidateSha === input.candidateSha &&
    parsed.data.contractSha256 === input.contract.sha256 && git(input.targetDir, ["rev-parse", "HEAD"]) === input.candidateSha &&
    changedPaths(input.targetDir).length === 0 && git(input.sourceDir, ["rev-parse", "HEAD"]) === input.contract.sourceCommit &&
    changedPaths(input.sourceDir).length === 0;
  const data = valid ? parsed.data : undefined;
  const rows = new Map<string, z.infer<typeof observation>>();
  const duplicate = new Set<string>();
  for (const row of data?.observations ?? []) {
    if (rows.has(row.id)) duplicate.add(row.id);
    rows.set(row.id, row);
  }
  const dotnet = input.backend === "aspnet-core";
  const targetWrites = dotnet ? { sites: [], skipped: [] } : await legacyJavaWriteSites(input.targetDir, [...rows.values()]
    .flatMap(row => row.kind === "write-site" && /^backend\/src\/main\/java\/.+\.java$/.test(row.counterpart.path) ?
      [row.counterpart.path] : [])).catch(() => ({ sites: [], skipped: [] }));
  const targetSql = await scanLegacySql(input.targetDir, [...rows.values()].flatMap(row =>
    row.kind === "write-site" && (dotnet ? /^backend\/(?:src\/.+\.cs|db\/migration\/.+\.sql)$/ :
      /^backend\/src\/main\/(?:java\/.*\.java|resources\/.*\.sql)$/).test(row.counterpart.path) ? [row.counterpart.path] : []),
    dotnet ? /\.(sql|cs)$/i : undefined);
  const unmapped = [];
  for (const item of effectiveObligations) {
    const row = rows.get(item.id);
    const missing = !row || duplicate.has(item.id) || row.kind !== item.kind;
    let matched = false;
    if (!missing && row.kind === "error" && item.kind === "error") {
      const sourceLine = await citedLine(input.sourceDir, row.trigger);
      const targetLine = await citedLine(input.targetDir, row.counterpart);
      matched = item.source.some(cite => cite.path === row.trigger.path && cite.line === row.trigger.line) &&
        /\.(?:java|cs)$/.test(row.trigger.path) && sourceLine?.includes(`"${item.name}"`) === true &&
        row.counterpart.path.startsWith(`${layout.sources}/`) && targetLine?.includes(`"${item.name}"`) === true &&
        row.legacyCode === item.name && row.targetCode === item.name;
    } else if (!missing && row.kind === "table" && item.kind === "table") {
      const entityLine = await citedLine(input.targetDir, row.entity);
      const migration = (await citedLine(input.targetDir, row.migration))?.match(createTable)?.[2];
      matched = row.entity.path.startsWith(`${layout.sources}/`) && row.migration.path.startsWith(`${layout.migrations}/`) &&
        item.name === row.table && entityMatches(entityLine, item.name, dotnet) && item.name === migration?.toUpperCase() && equals(row.query);
    } else if (!missing && row.kind === "write-site" && item.kind === "write-site" && input.canMutate?.(item.id)) {
      matched = row.chain.some(cite => cite.path === item.source.path && cite.line === item.source.line) &&
        (await Promise.all(row.chain.map(cite => citedLine(input.sourceDir, cite)))).every(Boolean) &&
        [...targetWrites.sites, ...targetSql.sites].some(site => site.path === row.counterpart.path && site.line === row.counterpart.line) &&
        ![...targetWrites.skipped, ...targetSql.skipped].some(file => file.path === row.counterpart.path) &&
        equals(row.before) && equals(row.after) && row.before.legacy !== row.after.legacy;
    }
    if (!matched) unmapped.push({ id: item.id, kind: item.kind, reason: missing ?
      "Independent observation is missing, duplicated or mismatched." : "Counterpart or differential observation did not match." });
  }
  const rules = data?.validation;
  const legacy = new Set(input.contract.validation.rules.map(key));
  const invented = (rules?.target ?? []).filter(row => !legacy.has(key(row))).map(({ unit, field, predicate, source }) =>
    ({ unit, field, predicate, source }));
  const unresolved = [...input.contract.validation.unresolved, ...rules?.unresolved ?? []];
  const cited = rules ? (await Promise.all([
    ...input.contract.validation.rules.map(row => citedLine(input.sourceDir, row.source)),
    ...rules.target.map(row => citedLine(input.targetDir, row.source)),
  ])).every(Boolean) : false;
  return {
    traceability: Boolean(data) && effectiveUnscanned.length === 0 && !unmapped.length &&
      rows.size === effectiveObligations.length && !duplicate.size,
    validation: Boolean(rules && cited) && !unresolved.length && !invented.length,
    coverage: { discovered: effectiveObligations.length, mapped: effectiveObligations.length - unmapped.length,
      unmapped, unscanned: effectiveUnscanned },
    invented, unresolved, evidence: valid ? evidence : undefined,
  };
}
