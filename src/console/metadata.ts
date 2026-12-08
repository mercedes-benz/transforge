// Implements metadata.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { containedFile, runId } from "./artifacts.ts";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const label = z.string().min(1).max(100);
const panels = z.enum(["timeline", "turns", "slices", "compiler", "contract", "promotion", "coverage", "scenarios", "api", "rows", "roles", "browser", "images", "docs"]);
const preview = z.string().max(150).pipe(z.url({ protocol: /^http$/, hostname: /^(127\.0\.0\.1|localhost)$/ }));
const metadata = z.strictObject({
  workflow: z.enum(["tf4.run", "tf4.twin-generate"]),
  steps: z.array(z.strictObject({
    id, title: label, panels: z.array(panels).max(8).default([]),
    operations: z.array(z.string().min(1).max(100)).max(10).default([]),
    states: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)).max(8).default([]), approval: z.boolean().default(false),
  })).min(1).max(8),
  parityEngines: z.array(z.strictObject({
    id, title: label, step: id,
    evidence: z.enum(["decoder", "contact", "coverage", "api", "roles", "rows", "browser"]),
    reference: z.string().min(1).max(220),
    evidenceRun: runId.optional(),
    scenarios: z.array(id).max(8).optional(),
  })).max(6),
  previews: z.array(z.strictObject({ title: label, url: preview })).max(4),
  archivedRuns: z.array(z.strictObject({ id: runId, budget: z.number().int().positive().optional() })).max(25).default([]),
}).refine(value => new Set(value.steps.map(step => step.id)).size === value.steps.length &&
  value.parityEngines.every(engine => value.steps.some(step => step.id === engine.step)), "Invalid console step mapping");

/** Describes console Metadata. */
export type ConsoleMetadata = z.infer<typeof metadata>;

/** Returns console Playbooks. */
export async function consolePlaybooks(repo: string) {
  const files = await readdir(path.join(repo, "playbooks"));
  const entries = await Promise.all(files.filter(file => file.endsWith(".console.yaml")).map(async file => {
    const source = await containedFile(repo, `playbooks/${file}`);
    if (!source) throw new Error("Invalid console playbook metadata path.");
    return [id.parse(file.slice(0, -".console.yaml".length)), metadata.parse(parse(await readFile(source, "utf8")))] as const;
  }));
  return new Map(entries);
}
