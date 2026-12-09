// Implements legacy slice coverage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { git } from "./fsutil.ts";
import { sliceCommitPaths } from "./legacy-slice-workspace.ts";
import type { Packet } from "./legacy-slices.ts";

/** Returns table Coverage. */
export function tableCoverage(target: string, packet: Packet, prior: Packet, commit: string, head: string) {
  const tables = packet.evidence?.tables;
  const obligations = packet.evidence?.obligations ?? [];
  if (packet.unit.kind !== "table" || packet.phase !== "source" || packet.unit.id !== prior.unit.id ||
    packet.entryPoint || packet.evidence?.sql?.length || packet.evidence?.validation?.length ||
    obligations.some(row => row.kind !== "table" || !prior.evidence?.obligations?.some(item => item.id === row.id)) ||
    tables?.length !== 1 ||
    JSON.stringify(tables) !== JSON.stringify(prior.evidence?.tables)) return;
  const { name, columns, columnRange } = tables[0]!;
  if (columnRange || !/^\w+$/.test(name) || !columns.length || columns.some(column => column[3])) return;
  const signature = name.toLowerCase();
  const files = sliceCommitPaths(target, commit);
  function unchanged(file: string) {
    try {
      const blob = git(target, ["rev-parse", `${commit}:${file}`]);
      if (blob === git(target, ["rev-parse", `${head}:${file}`])) return { file, blob, text: git(target, ["show", `${commit}:${file}`]) };
    } catch { return; }
  }
  const entity = files.filter(file => /^backend\/src\/main\/java\/.+\.java$/.test(file)).map(unchanged).find(item =>
    item && [...item.text.matchAll(/^\s*@(?:jakarta\.persistence\.)?Table\(\s*name\s*=\s*"([\w]+)"\s*\)/gm)]
      .some(match => match[1]?.toLowerCase() === signature));
  if (!entity) return;
  const migrations = files.filter(file => /^backend\/src\/main\/resources\/db\/migration\/.+\.sql$/.test(file)).map(unchanged);
  for (const migration of migrations) {
    const body = migration && new RegExp(`^CREATE TABLE(?: IF NOT EXISTS)? "?${signature}"? \\(\\s*([\\s\\S]+?)^\\);\\s*$`, "im").exec(migration.text)?.[1];
    if (!migration || !body) continue;
    const lines = body.trim().split(/\r?\n/).map(line => line.trim().replace(/,$/, "").toLowerCase());
    const keys = columns.filter(column => column[2]).map(column => String(column[0]).toLowerCase());
    const actualKey = lines.map(line => /^primary key\s*\(([^)]+)\)$/.exec(line)?.[1]).filter(Boolean);
    if (actualKey.length !== Number(keys.length > 0) || keys.length &&
      JSON.stringify(actualKey[0]!.split(",").map(key => key.trim())) !== JSON.stringify(keys)) continue;
    const declarations = lines.filter(line => !line.startsWith("primary key"));
    const normalize = (type: unknown) => type === "decimal" ? "numeric" : type;
    if (declarations.length !== columns.length || !columns.every(([column, type]) => declarations.some(line =>
      line.replace(/ not null$/, "").replace(/ decimal$/, " numeric") === `${String(column).toLowerCase()} ${normalize(type)}`))) continue;
    return { table: name, schemaSha256: createHash("sha256").update(JSON.stringify(tables)).digest("hex"),
      evidence: [{ file: entity.file, blob: entity.blob }, { file: migration.file, blob: migration.blob }] };
  }
}
