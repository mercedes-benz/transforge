// Implements schemas.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { citationSchema } from "./citations.ts";
import type { SalvageKind } from "../playbook/schema.ts";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/);
const skipped = z.strictObject({ skipped: z.literal(true), reason: z.string().min(1).max(500) });
const body = {
  images: z.strictObject({ kind: z.literal("images"), frames: z.array(z.strictObject({
    id, png: z.string().max(300), width: z.number().int().min(1).max(4096), height: z.number().int().min(1).max(4096),
    anchorX: z.number().int(), anchorY: z.number().int(), palette: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(256),
    sha256: z.string().regex(/^[a-f0-9]{64}$/), citation: citationSchema })).min(1).max(4000),
    roles: z.strictObject({ heroFrameId: id.optional(), floorFrameId: id.optional() }).optional() }),
  records: z.strictObject({ kind: z.literal("records"), rules: z.record(id, z.strictObject({
    symbol: z.string().min(1).max(80).optional(),
    value: z.union([z.number(), z.string().max(200), z.null()]), unit: z.string().max(40), citation: citationSchema })
    .refine(rule => (rule.value === null) === ("unknown" in rule.citation), "value is null exactly when the citation is unknown")) }),
  sequences: z.strictObject({ kind: z.literal("sequences"), sequences: z.array(z.strictObject({
    id, frames: z.array(z.strictObject({ ref: id, ticks: z.number().int().min(1).max(1000), dx: z.number().int().optional() })).min(1).max(500), citation: citationSchema })).min(1).max(2000) }),
  graph: z.strictObject({ kind: z.literal("graph"),
    nodes: z.array(z.strictObject({ id, data: z.record(z.string(), z.json()).optional(), citation: citationSchema })).min(1).max(5000),
    links: z.array(z.strictObject({ from: id, to: id, label: z.string().max(40).optional() })).max(20000) }),
  events: z.strictObject({ kind: z.literal("events"), events: z.array(z.strictObject({
    id, notes: z.array(z.strictObject({ pitchHz: z.number().positive().nullable(), durationTicks: z.number().int().min(1).max(10000) })).max(2000),
    tempo: z.number().positive().nullable(), citation: citationSchema })).min(1).max(1000) }),
  composition: z.strictObject({ kind: z.literal("composition"),
    grid: z.strictObject({ tileWidth: z.number().int().min(1).max(512), tileHeight: z.number().int().min(1).max(512), columns: z.number().int().min(1).max(64), rows: z.number().int().min(1).max(64),
      originX: z.number().int(), originY: z.number().int(), screenWidth: z.number().int().min(1).max(4096), screenHeight: z.number().int().min(1).max(4096), citation: citationSchema }),
    pieces: z.array(z.strictObject({ id, layers: z.array(z.strictObject({ frameId: id, dx: z.number().int(), dy: z.number().int(),
      mask: z.enum(["and", "ora", "sta", "xor", "mask-ora"]), layer: z.number().int().min(0).max(32) })).max(16), citation: citationSchema })
      .refine(piece => ("unknown" in piece.citation) === (piece.layers.length === 0), "a piece has layers exactly when its citation is not unknown")).min(1).max(512) }),
} satisfies Record<Exclude<SalvageKind, "framemap">, z.ZodType>;

function frameMap(attribute?: string) {
  const extra = attribute ? { [attribute]: z.number().int().nullable().optional() } : {};
  const row = z.strictObject({
    ...extra, ref: id, frameId: id.nullable(), dx: z.number().int(), dy: z.number().int(), citation: citationSchema,
  }).refine(value => (value.frameId === null) === ("unknown" in value.citation),
    "frameId is null exactly when the citation is unknown");
  return z.strictObject({ kind: z.literal("framemap"), frames: z.array(row).min(1).max(5000) });
}

/** Output schema for a salvage kind; any category may instead record { skipped, reason } when its sources are empty. */
export const salvageOutputSchema = (kind: SalvageKind, attribute?: string) =>
  z.union([kind === "framemap" ? frameMap(attribute) : body[kind], skipped]);
/** Describes salvage Output. */
export type SalvageOutput<K extends SalvageKind> = K extends keyof typeof body
  ? z.infer<(typeof body)[K]> : z.infer<ReturnType<typeof frameMap>>;
