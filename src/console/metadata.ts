// Implements metadata.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { movedAsset } from "../../modules/playbook-asset-paths.ts";
import { playbookDirectories } from "../playbook/locations.ts";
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
export async function playbookFiles(repo: string, suffix: string) {
  const groups = await Promise.all(playbookDirectories.map(async dir => {
    const entries = await readdir(path.join(repo, dir), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" || dir === "playbooks") throw error;
      return [];
    });
    return entries.filter(entry => entry.isFile() && entry.name.endsWith(suffix))
      .map(entry => [entry.name.slice(0, -suffix.length), `${dir}/${entry.name}`] as const);
  }));
  const files = new Map<string, string>();
  for (const [id, relative] of groups.flat()) {
    if (files.has(id)) throw new Error("Duplicate playbook ID.");
    files.set(id, relative);
  }
  return files;
}

export async function containedPlaybook(repo: string, id: string, suffix = ".yaml") {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(id)) return;
  const relative = (await playbookFiles(repo, suffix)).get(id);
  return relative && containedFile(repo, relative);
}

export async function containedProfilePlaybook(repo: string, relative: string) {
  const original = await containedFile(repo, relative);
  if (original) return original;
  const alias = movedAsset(relative);
  if (alias?.endsWith(".yaml")) return containedFile(repo, alias);
}

export async function consolePlaybooks(repo: string) {
  const files = await playbookFiles(repo, ".console.yaml");
  const entries = await Promise.all([...files].map(async ([name, relative]) => {
    const source = await containedFile(repo, relative);
    if (!source) throw new Error("Invalid console playbook metadata path.");
    return [id.parse(name), metadata.parse(parse(await readFile(source, "utf8")))] as const;
  }));
  return new Map(entries);
}
