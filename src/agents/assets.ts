// Implements assets.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { catalogPlaybookContents, parseCatalogReference } from "../project/catalog-source.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";
import { movedAsset } from "../../modules/playbook-asset-paths.ts";
import { projectPlaybooks } from "../playbook/locations.ts";
import { renderPromptText } from "./prompt-layouts.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
/** Defines asset Id. */
export const assetId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const definition = z.strictObject({
  id: assetId, label: z.string().min(1).max(80), runtime: z.enum(["codex", "devin", "claude-code"]),
  image: z.string().regex(/^[a-z0-9][a-zA-Z0-9._:/@-]{0,249}$/).optional(),
  skills: z.array(assetId).max(30),
});
/** Defines receipt Asset. */
export const receiptAsset = z.strictObject({ path: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), contents: z.string() });
/** Describes receipt Asset. */
export type ReceiptAsset = z.infer<typeof receiptAsset>;

async function asset(repo: string, relative: string): Promise<ReceiptAsset> {
  const base = await realpath(repo);
  const resolve = async (name: string) => {
    const file = path.resolve(base, name);
    if (!file.startsWith(base + path.sep) || await realpath(file) !== file) throw new Error("Invalid asset path.");
    return file;
  };
  const file = await resolve(relative).catch(error => {
    const alias = movedAsset(relative);
    if (error.code !== "ENOENT" || !alias) throw error;
    return resolve(alias);
  });
  const info = await stat(file);
  if (!info.isFile() || info.size > 128_000) throw new Error("Invalid asset file.");
  const bytes = await readFile(file);
  const contents = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  return { path: relative, sha256: createHash("sha256").update(bytes).digest("hex"), contents };
}

export { asset as readAsset };

async function agentDefinition(repo: string, id: string) {
  const source = await asset(repo, `agents/${assetId.parse(id)}.yaml`);
  const config = definition.parse(parse(source.contents));
  if (config.id !== id) throw new Error("Agent ID must match its filename.");
  return { config, source };
}

const skillMetadata = z.strictObject({
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
  description: z.string().trim().min(1).max(1024),
  metadata: z.record(z.string(), z.string()).optional(),
});
const skillPath = (id: string) => `skills/${assetId.parse(id)}/SKILL.md`;
export const architecturePresentationSkill = skillPath("architecture-presentation");
export const legacyArchitecturePresentationSkill = "playbooks/architecture-presentation.skill.md";
const playbookSelection = z.object({ skills: z.array(assetId).max(30).optional(), presentationArchitecture: z.object({}).optional(),
  webTemplate: z.object({ npm: z.string().regex(/^assets\/npm\/[a-z0-9][\w.-]{0,60}$/) }).optional() });
const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

async function loadSkill(repo: string, id: string, workflow: boolean) {
  const skill = await asset(repo, skillPath(id));
  validateSkill(skill.contents, id);
  if (workflow) validatePlaybookSkill(skill.contents, id);
  return skill;
}

export function validateSkill(contents: string, id: string, historical = false) {
  const header = frontmatter.exec(contents)?.[1];
  const fields = header ? parse(header) : undefined;
  const schema = historical ? skillMetadata.extend({ trigger: z.string().trim().min(1).max(1024).optional() }) : skillMetadata;
  if (!fields || schema.parse(fields).name !== id) throw new Error("Playbook skill metadata must match its selected ID.");
}

/** Validate the metadata and workflow sections of an explicitly selected skill. */
export function validatePlaybookSkill(contents: string, id: string, historical = false) {
  validateSkill(contents, id, historical);
  const body = contents.replace(frontmatter, "").replace(/\r\n/g, "\n");
  const current = [
    ["Process", /^1\. \S/m],
    ["Verification", /^- \[ \] \S/m],
    ["Anti-Rationalization", /^Example: \S/m],
    ["Red Flags", /^- \S/m],
  ] as const;
  const legacy = [
    ["Steps", /^1\. \S/m],
    ["Completion checklist", /^- \[ \] \S/m],
    ["Stop when unsure", /^Example: \S/m],
  ] as const;
  for (const [heading, entry] of historical && body.includes("\n## Steps\n") ? legacy : current) {
    const section = body.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];
    if (!section || !entry.test(section)) throw new Error(`Playbook skill requires a populated ${heading} section.`);
  }
}

/** Include structured skill instructions for runners that read only the turn prompt. */
export function withStructuredSkills(prompt: string, assets?: ReceiptAsset[]) {
  const instruction = assets?.filter(item => item.path.startsWith("skills/") && frontmatter.test(item.contents) &&
    item.path !== architecturePresentationSkill && item.path !== skillPath("source-fidelity"))
    .map(item => item.contents.replace(frontmatter, "").trim()).join("\n\n");
  return instruction ? `${instruction}\n\n${prompt}` : prompt;
}

/** Returns agent Definitions. */
export async function agentDefinitions(repo: string) {
  return Promise.all((await readdir(path.join(repo, "agents"))).filter(file => file.endsWith(".yaml"))
    .map(async file => (await agentDefinition(repo, file.slice(0, -5))).config));
}

/** Read Run Assets. */
async function promptAssets(repo: string, relative = "prompts") {
  const files = await readdir(path.join(repo, relative)).catch((error: NodeJS.ErrnoException) => {
    if (relative !== "prompts" && error.code === "ENOENT") return [];
    throw error;
  });
  return Promise.all(files.filter(file => file.endsWith(".hbs")).sort().map(file => asset(repo, `${relative}/${file}`)));
}

function playbookAssetPath(repo: string, playbook: string) {
  const ref = parseCatalogReference(playbook);
  return ref ? `playbooks/catalog/${ref.tenant}/${ref.project}/${ref.playbook}${ref.revision ? "@" + ref.revision : ""}.yaml` : path.relative(repo, playbook);
}

export async function readRunAssets(repo: string, playbook: string, agentId: string) {
  const { config, source } = await agentDefinition(repo, agentId);
  if (!config.image) throw new Error("The selected agent has no runtime image.");
  const relative = playbookAssetPath(repo, playbook);
  const contents = await catalogPlaybookContents(playbook);
  const book = contents === undefined ? await asset(repo, relative) :
    { path: relative, contents, sha256: createHash("sha256").update(contents).digest("hex") };
  const selection = playbookSelection.parse(parse(book.contents));
  const selected = new Set(selection.skills);
  const skills = new Set([...config.skills, ...selected]);
  const [resolvedSkills, prompts] = await Promise.all([
    Promise.all([...skills].map(id => loadSkill(repo, id, selected.has(id)))),
    Promise.all(["prompts", "prompts/layouts", "prompts/partials",
      ...(contents !== undefined || path.dirname(movedAsset(relative) ?? relative) === projectPlaybooks ? [`${projectPlaybooks}/prompts`] : [])]
      .map(dir => promptAssets(repo, dir))).then(files => files.flat()),
  ]);
  const presentation = selection.presentationArchitecture ? await loadSkill(repo, "architecture-presentation", true) : undefined;
  const template = selection.webTemplate ? await Promise.all(["package.json", "package-lock.json"].map(name => asset(repo, `playbooks/${selection.webTemplate!.npm}/${name}`))) : [];
  return [source, book, ...resolvedSkills, ...prompts, ...(presentation ? [presentation] : []), ...template];
}

/** Returns active Agent. */
export function activeAgent(assets: ReceiptAsset[] | undefined) {
  const source = assets?.find(item => item.path.startsWith("agents/"));
  if (source) return definition.parse(parse(source.contents));
}

/** Returns recorded Playbook. */
export function recordedPlaybook(repo: string, playbook: string, assets?: ReceiptAsset[]) {
  return receiptFile(playbookAssetPath(repo, playbook), assets)?.contents;
}

function receiptFile(relative: string, assets?: ReceiptAsset[]) {
  return assets?.find(item => item.path === relative) ??
    assets?.find(item => movedAsset(item.path) === relative || movedAsset(relative) === item.path);
}

/** Returns prompt Reference. */
export async function promptReference(text: string, assets?: ReceiptAsset[]) {
  if (text.startsWith("@project-prompt/"))
    return renderPromptFile(`${projectPlaybooks}/prompts/${assetId.parse(text.slice(16))}.hbs`, {}, assets);
  return text.startsWith("@prompt/") ? renderPrompt(text.slice(8), {}, assets) : text;
}

/** Render Prompt. */
export async function renderPrompt(name: string, data: object, assets?: ReceiptAsset[]) {
  return renderPromptFile(`prompts/${assetId.parse(name)}.hbs`, data, assets);
}

async function renderPromptFile(relative: string, data: object, assets?: ReceiptAsset[]) {
  const source = assets ? receiptFile(relative, assets) : await asset(root, relative);
  if (!source) throw new Error("Prompt not found in the run receipt.");
  return renderPromptText(source.contents, data, async name => {
    const relative = `prompts/${name}.hbs`;
    const partial = assets ? assets.find(item => item.path === relative) : await asset(root, relative);
    if (!partial) throw new Error("Prompt partial not found in the run receipt.");
    return partial.contents;
  });
}

/** Render a new prompt version only when it belongs to this run. */
export function renderPromptV2(name: string, data: object, assets?: ReceiptAsset[]) {
  const versioned = `${assetId.parse(name)}-v2`;
  return renderPrompt(!assets || assets.some(item => item.path === `prompts/${versioned}.hbs`) ? versioned : name, data, assets);
}

/** Returns skill Text. */
export async function skillText(name: string, assets?: ReceiptAsset[]) {
  const relative = skillPath(name);
  const source = assets ? assets.find(item => item.path === relative || item.path === `skills/${name}.md`) : await loadSkill(root, name, false);
  if (!source) throw new Error("Skill not found in the run receipt.");
  return source.contents.replace(frontmatter, "").replace(/^(?:<!-- SPDX-[^\n]* -->\r?\n)+\r?\n/, "").replace(/\n$/, "");
}
