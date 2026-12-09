// Implements assets.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Handlebars from "handlebars";
import { parse } from "yaml";
import { z } from "zod";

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
  const file = path.resolve(base, relative);
  if (!file.startsWith(base + path.sep) || await realpath(file) !== file) throw new Error("Invalid asset path.");
  const info = await stat(file);
  if (!info.isFile() || info.size > 128_000) throw new Error("Invalid asset file.");
  const bytes = await readFile(file);
  const contents = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  return { path: relative, sha256: createHash("sha256").update(bytes).digest("hex"), contents };
}

async function agentDefinition(repo: string, id: string) {
  const source = await asset(repo, `agents/${assetId.parse(id)}.yaml`);
  const config = definition.parse(parse(source.contents));
  if (config.id !== id) throw new Error("Agent ID must match its filename.");
  return { config, source };
}

const skillMetadata = z.strictObject({
  name: assetId, description: z.string().trim().min(1).max(1024), trigger: z.string().trim().min(1).max(1024),
});
export const architecturePresentationSkill = "playbooks/architecture-presentation.skill.md";
const playbookSelection = z.object({ skills: z.array(assetId).max(30).optional(), presentationArchitecture: z.object({}).optional() });
const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

async function playbookSkill(repo: string, id: string) {
  const skill = await asset(repo, `skills/${id}.md`);
  validatePlaybookSkill(skill.contents, id);
  return skill;
}

/** Validate the metadata and workflow sections of an explicitly selected skill. */
export function validatePlaybookSkill(contents: string, id: string) {
  const metadata = frontmatter.exec(contents)?.[1];
  if (!metadata || skillMetadata.parse(parse(metadata)).name !== id)
    throw new Error("Playbook skill metadata must match its selected ID.");
  const body = contents.replace(frontmatter, "").replace(/\r\n/g, "\n");
  for (const [heading, entry] of [
    ["Steps", /^1\. \S/m],
    ["Completion checklist", /^- \[ \] \S/m],
    ["Stop when unsure", /^Example: \S/m],
  ] as const) {
    const section = body.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];
    if (!section || !entry.test(section)) throw new Error(`Playbook skill requires a populated ${heading} section.`);
  }
}

/** Include structured skill instructions for runners that read only the turn prompt. */
export function withStructuredSkills(prompt: string, assets?: ReceiptAsset[]) {
  const instruction = assets?.filter(item => item.path.startsWith("skills/") && frontmatter.test(item.contents))
    .map(item => item.contents.replace(frontmatter, "").trim()).join("\n\n");
  return instruction ? `${instruction}\n\n${prompt}` : prompt;
}

/** Returns agent Definitions. */
export async function agentDefinitions(repo: string) {
  return Promise.all((await readdir(path.join(repo, "agents"))).filter(file => file.endsWith(".yaml"))
    .map(async file => (await agentDefinition(repo, file.slice(0, -5))).config));
}

/** Read Run Assets. */
export async function readRunAssets(repo: string, playbook: string, agentId: string) {
  const { config, source } = await agentDefinition(repo, agentId);
  if (!config.image) throw new Error("The selected agent has no runtime image.");
  const relative = path.relative(repo, playbook);
  const book = await asset(repo, relative);
  const selection = playbookSelection.parse(parse(book.contents));
  const selected = new Set(selection.skills);
  const skills = new Set([...config.skills, ...selected]);
  const [resolvedSkills, prompts] = await Promise.all([
    Promise.all([...skills].map(id => selected.has(id) ? playbookSkill(repo, id) : asset(repo, `skills/${id}.md`))),
    readdir(path.join(repo, "prompts")).then(files => Promise.all(files.filter(file => file.endsWith(".hbs"))
      .map(file => asset(repo, `prompts/${file}`)))),
  ]);
  const presentation = selection.presentationArchitecture ? await asset(repo, architecturePresentationSkill) : undefined;
  return [source, book, ...resolvedSkills, ...prompts, ...(presentation ? [presentation] : [])];
}

/** Returns active Agent. */
export function activeAgent(assets: ReceiptAsset[] | undefined) {
  const source = assets?.find(item => item.path.startsWith("agents/"));
  if (source) return definition.parse(parse(source.contents));
}

/** Returns recorded Playbook. */
export function recordedPlaybook(repo: string, playbook: string, assets?: ReceiptAsset[]) {
  return assets?.find(item => item.path === path.relative(repo, playbook))?.contents;
}

/** Returns prompt Reference. */
export async function promptReference(text: string, assets?: ReceiptAsset[]) {
  return text.startsWith("@prompt/") ? renderPrompt(text.slice(8), {}, assets) : text;
}

/** Render Prompt. */
export async function renderPrompt(name: string, data: object, assets?: ReceiptAsset[]) {
  const relative = `prompts/${assetId.parse(name)}.hbs`;
  const source = assets ? assets.find(item => item.path === relative) : await asset(root, relative);
  if (!source) throw new Error("Prompt not found in the run receipt.");
  return Handlebars.compile(source.contents, { strict: true, noEscape: true })(data).replace(/\n$/, "");
}

/** Render a new prompt version only when it belongs to this run. */
export function renderPromptV2(name: string, data: object, assets?: ReceiptAsset[]) {
  const versioned = `${assetId.parse(name)}-v2`;
  return renderPrompt(!assets || assets.some(item => item.path === `prompts/${versioned}.hbs`) ? versioned : name, data, assets);
}

/** Returns skill Text. */
export async function skillText(name: string, assets?: ReceiptAsset[]) {
  const relative = `skills/${assetId.parse(name)}.md`;
  const source = assets ? assets.find(item => item.path === relative) : await asset(root, relative);
  if (!source) throw new Error("Skill not found in the run receipt.");
  return source.contents.replace(/\n$/, "");
}
