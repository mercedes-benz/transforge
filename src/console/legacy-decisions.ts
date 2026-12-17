// Implements legacy decisions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { z } from "zod";
import { legacyDecisions } from "../project/legacy-decisions.ts";
import { projectSchema } from "../project/schema.ts";
import { classifyLegacyFile } from "../../modules/legacy-inventory/file-coverage.ts";
import { missingFileExclusions } from "./artifacts.ts";
import { projectDefinition } from "./project-directory.ts";
import { recordProjectLaunch } from "./project-receipts.ts";

const projectId = /^[a-z][a-z0-9-]{0,39}$/;
const versionOf = (text: string) => createHash("sha256").update(text).digest("hex");
const pending = new Map<string, Promise<unknown>>();
/** Defines legacy Decision Update. */
export const legacyDecisionUpdate = z.strictObject({
  version: z.string().regex(/^[a-f0-9]{64}$/),
  decisions: legacyDecisions,
});

async function configuredProject(repo: string, id: string) {
  if (!projectId.test(id)) return;
  const file = await projectDefinition(repo, id);
  if (!file) return;
  const text = await readFile(file, "utf8");
  const doc = parseDocument(text);
  if (doc.errors.length) return;
  const parsed = projectSchema.safeParse(doc.toJS({ maxAliasCount: 0 }));
  if (parsed.success && parsed.data.name === id && parsed.data.legacyInventory)
    return { file, text, doc, project: parsed.data, version: versionOf(text) };
}

/** Get Legacy Decisions. */
export async function getLegacyDecisions(repo: string, id: string, runRoot?: string) {
  const current = await configuredProject(repo, id);
  if (!current) return;
  const decisions = current.project.legacyDecisions ?? {
    exclusions: [], libraries: [], database: { mode: "not-configured" as const },
  };
  const inventory = runRoot ? await missingFileExclusions(runRoot) : undefined;
  if (!inventory) return { version: current.version, decisions };
  const excluded = new Set(decisions.exclusions.map(item => item.path));
  const candidates = inventory.exclusionCandidates ?? inventory.missingExclusions.map(path => ({ path, category: classifyLegacyFile(path) }));
  return { version: current.version, decisions, exclusionCandidates: candidates.filter(item => !excluded.has(item.path)) };
}

async function replaceYaml(file: string, text: string, mode: number) {
  const temp = path.join(path.dirname(file), `.${randomUUID()}.yaml.tmp`);
  await writeFile(temp, text, { mode, flag: "wx" });
  try { await rename(temp, file); }
  finally { await unlink(temp).catch(() => undefined); }
}

/** Save Legacy Decisions. */
export async function saveLegacyDecisions(repo: string, id: string, input: z.infer<typeof legacyDecisionUpdate>,
  record = recordProjectLaunch) {
  const key = path.join(repo, "projects", id);
  const update = (pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const current = await configuredProject(repo, id);
    if (!current) return { status: "missing" as const };
    if (input.version !== current.version) return { status: "conflict" as const };
    const project = projectSchema.parse({ ...current.project, legacyDecisions: input.decisions });
    current.doc.set("legacyDecisions", input.decisions);
    const text = current.doc.toString();
    const mode = (await stat(current.file)).mode & 0o777;
    await replaceYaml(current.file, text, mode);
    try { await record(project); }
    catch (error) {
      if (await readFile(current.file, "utf8") === text) await replaceYaml(current.file, current.text, mode);
      throw error;
    }
    return { status: "saved" as const, version: versionOf(text), decisions: input.decisions };
  });
  pending.set(key, update);
  try { return await update; }
  finally { if (pending.get(key) === update) pending.delete(key); }
}
