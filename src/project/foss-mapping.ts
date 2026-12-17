// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";

const coordinate = z.string().min(1).max(500).regex(/^[\w@+.:*/-]+$/u);
const reference = z.string().trim().min(1).max(500).regex(/^[^\p{C}]+$/u);
const replacement = z.strictObject({
  legacyCoordinate: coordinate,
  disposition: z.literal("replace-with").optional(),
  fossCoordinate: coordinate.refine(value => !value.includes("*")),
  pinnedVersion: z.string().max(100).regex(/^\d+(?:u\d+)?(?:\.\d+)*(?:[-+][\w.+-]+)?$/u)
    .refine(value => !/snapshot/i.test(value)),
  license: z.string().max(100).regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/u),
  vettingEvidence: z.strictObject({ license: reference, vulnerabilities: reference, compatibility: reference }),
  rationale: reference,
});
const drop = z.strictObject({
  legacyCoordinate: coordinate,
  disposition: z.literal("drop"),
  rationale: reference,
  operatorAcknowledged: z.literal(true),
});

export const fossMapping = z.strictObject({
  version: z.literal(1),
  mappings: z.array(z.union([replacement, drop])).max(5000)
    .refine(entries => new Set(entries.map(entry => entry.legacyCoordinate)).size === entries.length),
});

export function checkFossMapping(value: unknown, libraries: LegacyInventory["libraries"],
  decisions?: readonly { id: string; disposition: { mode: string }; assumption?: unknown }[]) {
  const result = fossMapping.safeParse(value);
  if (!result.success) return;
  const expected = new Set([...libraries.imports.map(item => item.name), ...libraries.jars]);
  if (result.data.mappings.length !== expected.size ||
      result.data.mappings.some(item => !expected.has(item.legacyCoordinate))) return;
  if (decisions) {
    const dropped = new Set(decisions.filter(item => item.disposition.mode === "drop" && !item.assumption).map(item => item.id));
    if (result.data.mappings.some(item => item.disposition === "drop" && !dropped.has(item.legacyCoordinate))) return;
  }
  return result.data;
}
