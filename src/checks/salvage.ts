// Implements salvage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { SalvageKind } from "../playbook/schema.ts";
import { citationProblems, type Citation, type PinnedReader } from "./citations.ts";
import { crossCheck, type CategoryOptions, type Peers } from "./crossref.ts";
import { salvageOutputSchema } from "./schemas.ts";

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Describes salvage Check Input. */
export interface SalvageCheckInput {
  workspace: string; category: string; kind: SalvageKind; output: string; declared: string[]; read: PinnedReader; definitionPattern?: string;
  options?: Pick<CategoryOptions, "minLinkedRooms" | "tileTypeMask">; peers?: Peers; frameAttribute?: string;
}
/** Describes salvage Check Result. */
export interface SalvageCheckResult { ok: boolean; problems: string[]; counts: Record<string, number>; hash?: string; pngs: string[] }

async function regularFile(root: string, relative: string) {
  const file = path.join(await realpath(root).catch(() => root), relative);
  const info = await lstat(file).catch(() => undefined);
  return info?.isFile() && await realpath(file) === file ? file : undefined;
}

function citationsOf(data: Record<string, unknown>): { where: string; citation: Citation }[] {
  const rows = (key: string) => (data[key] ?? []) as { id: string; citation: Citation }[];
  switch (data.kind) {
    case "images": return rows("frames").map(row => ({ where: `frame ${row.id}`, citation: row.citation }));
    case "sequences": return rows("sequences").map(row => ({ where: `sequence ${row.id}`, citation: row.citation }));
    case "events": return rows("events").map(row => ({ where: `event ${row.id}`, citation: row.citation }));
    case "graph": return rows("nodes").map(row => ({ where: `node ${row.id}`, citation: row.citation }));
    case "composition": return [{ where: "grid", citation: (data.grid as { citation: Citation }).citation }, ...rows("pieces").map(row => ({ where: `piece ${row.id}`, citation: row.citation }))];
    case "framemap": return ((data.frames ?? []) as { ref: string; citation: Citation }[]).map(row => ({ where: `frame ref ${row.ref}`, citation: row.citation }));
    default: return Object.entries(data.rules as Record<string, { citation: Citation }>).map(([key, row]) => ({ where: `rule ${key}`, citation: row.citation }));
  }
}

/** Deterministic, independent verification of one salvage output against the pinned source. */
export async function checkSalvage(input: SalvageCheckInput): Promise<SalvageCheckResult> {
  const result: SalvageCheckResult = { ok: false, problems: [], counts: {}, pngs: [] };
  const file = await regularFile(input.workspace, input.output);
  const raw = file && await readFile(file);
  if (!raw || raw.length > 8_000_000) { result.problems.push(`${input.output} is missing or is not a regular file under 8 MB.`); return result; }
  result.hash = createHash("sha256").update(raw).digest("hex");
  let value: unknown;
  try { value = JSON.parse(raw.toString("utf8")); } catch { result.problems.push(`${input.output} must contain valid JSON.`); return result; }
  const parsed = salvageOutputSchema(input.kind, input.frameAttribute).safeParse(value);
  if (!parsed.success) {
    const skipped = typeof value === "object" && value !== null && "skipped" in value;
    const issues = parsed.error.issues.flatMap(issue =>
      issue.code === "invalid_union" && issue.path.length === 0 ? issue.errors[skipped ? 1 : 0] ?? [issue] : [issue]);
    result.problems.push(...issues.slice(0, 8).map(issue => `${input.output} ${issue.path.join(".") || "document"}: ${issue.message}`));
    return result;
  }
  const data = parsed.data as Record<string, unknown>;
  if ("skipped" in data) { result.counts = { skipped: 1 }; result.ok = true; return result; }
  const declared = new Set(input.declared);
  for (const { where, citation } of citationsOf(data)) result.problems.push(...await citationProblems(where, citation, declared, input.read));
  if (data.kind === "records" && input.definitionPattern) {
    const rules = data.rules as Record<string, { symbol?: string; value: unknown; citation: Citation }>;
    for (const [key, rule] of Object.entries(rules)) {
      if ("unknown" in rule.citation) continue;
      if (!rule.symbol) { if (typeof rule.value === "number") result.problems.push(`rule ${key} has a numeric value but no symbol; name the constant defined on the cited line.`); continue; }
      if (!("line" in rule.citation)) { result.problems.push(`rule ${key} must cite the line that defines ${rule.symbol}, not a byte range.`); continue; }
      const text = (await input.read(rule.citation.path))?.toString("utf8").split(/\r?\n/)[rule.citation.line - 1];
      const pattern = new RegExp(input.definitionPattern.replaceAll("<name>", rule.symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "i");
      if (text !== undefined && !pattern.test(text)) result.problems.push(`rule ${key} cites ${rule.citation.path}:${rule.citation.line}, which does not define ${rule.symbol} (expected a line matching ${pattern}); cite the definition, not a usage.`);
    }
  }
  if (data.kind === "images") {
    const frames = data.frames as { id: string; png: string; width: number; height: number; sha256: string }[];
    const prefix = `salvaged/${input.category}/`;
    result.counts = { frames: frames.length };
    if (new Set(frames.map(frame => frame.id)).size !== frames.length) result.problems.push("Frame ids must be unique.");
    for (const [role, frameId] of Object.entries((data.roles ?? {}) as Record<string, string>)) if (!frames.some(frame => frame.id === frameId)) result.problems.push(`roles.${role} names unknown frame ${frameId}.`);
    for (const frame of frames) {
      const clean = frame.png.startsWith(prefix) && frame.png.endsWith(".png") && !frame.png.split("/").some(part => part === ".." || part === ".");
      const png = clean ? await regularFile(input.workspace, frame.png) : undefined;
      if (!png) { result.problems.push(`Frame ${frame.id} png ${frame.png} must be a regular .png file under ${prefix}.`); continue; }
      const bytes = await readFile(png);
      if (bytes.length < 33 || !bytes.subarray(0, 8).equals(pngSignature) || bytes.toString("latin1", 12, 16) !== "IHDR") { result.problems.push(`Frame ${frame.id} png is not a PNG.`); continue; }
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
      if (width !== frame.width || height !== frame.height) result.problems.push(`Frame ${frame.id} png is ${width}x${height} but the manifest says ${frame.width}x${frame.height}.`);
      if (createHash("sha256").update(bytes).digest("hex") !== frame.sha256) result.problems.push(`Frame ${frame.id} png sha256 does not match the manifest.`);
      result.pngs.push(frame.png);
    }
  } else {
    const list = (key: string) => data[key];
    result.counts = { entries: Array.isArray(list("nodes")) ? (list("nodes") as unknown[]).length : Array.isArray(list("events")) ? (list("events") as unknown[]).length
      : Array.isArray(list("sequences")) ? (list("sequences") as unknown[]).length : Object.keys((list("rules") ?? {}) as object).length };
  }
  const cross = crossCheck(data, input.options ?? {}, input.peers ?? {});
  result.problems.push(...cross.problems);
  Object.assign(result.counts, cross.counts);
  result.problems = result.problems.slice(0, 8);
  result.ok = result.problems.length === 0;
  return result;
}
