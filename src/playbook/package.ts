// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { activeAgent, promptReference, readAsset, readRunAssets, receiptAsset, validateSkill } from "../agents/assets.ts";
import { playbookDirectories } from "./locations.ts";
import { loadPlaybook } from "./schema.ts";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
const hexDigest = z.string().regex(/^[a-f0-9]{64}$/);
const maxBytes = 8_000_000;
const maxAssetBytes = 128_000;
const revision = { engine: "transforge4", assetApi: 1 } as const;
const packageSchema = z.strictObject({
  schemaVersion: z.literal(1),
  compatibility: z.strictObject({ engine: z.literal(revision.engine), assetApi: z.literal(revision.assetApi) }),
  id,
  kind: z.enum(["conversion", "twin"]),
  entrypoint: z.string().max(128),
  assets: z.array(receiptAsset.extend({ path: z.string().max(240), contents: z.string().max(maxAssetBytes) })).min(1).max(250),
});
type Manifest = z.infer<typeof packageSchema>;

const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const packageName = (name: string) => `${id.parse(name)}.tf4-playbook.json`;
const promptPath = /^(?:prompts\/(?:(?:layouts|partials)\/)?|projects\/playbooks\/prompts\/)[a-z0-9][a-z0-9-]{0,79}\.hbs$/;
const agentPath = /^agents\/[a-z0-9][a-z0-9-]{0,79}\.yaml$/;
const skillPath = /^skills\/([a-z0-9][a-z0-9-]{0,63})\/SKILL\.md$/;

async function dependencies(manifest: Pick<Manifest, "id" | "kind" | "entrypoint">, contents: string) {
  const { id, kind, entrypoint } = manifest;
  if (!playbookDirectories.some(dir => entrypoint === `${dir}/${id}.yaml`)) throw new Error("Invalid package entrypoint.");
  const rules = new Set<string>(), prompts = new Set<string>();
  let skills: string[] = [];
  let architecture = false;
  if (kind === "conversion") {
    const spec = await loadPlaybook(entrypoint, contents);
    if (spec.id !== id) throw new Error("Packaged playbook ID does not match.");
    skills = spec.skills ?? [];
    for (const category of spec.salvage.categories) prompts.add(category.prompt);
    for (const slice of spec.convert.slices) {
      prompts.add(slice.scope);
      for (const name of slice.ruleFiles ?? []) rules.add(path.posix.join(path.posix.dirname(entrypoint), name));
    }
    return { spec, rules, prompts, skills, architecture };
  }
  const spec = await loadTwinPlaybook(entrypoint, contents);
  if (spec.id !== id) throw new Error("Packaged playbook ID does not match.");
  if (spec.generation) {
    prompts.add(spec.generation.scope);
    for (const prompt of Object.values(spec.generation.slices ?? {})) prompts.add(prompt);
  }
  architecture = Boolean(spec.presentationArchitecture);
  return { spec, rules, prompts, skills, architecture };
}

async function validateManifest(manifest: Manifest) {
  const assets = new Map<string, string>();
  for (const entry of manifest.assets) {
    if (assets.has(entry.path) || Buffer.byteLength(entry.contents) > maxAssetBytes || digest(entry.contents) !== entry.sha256)
      throw new Error("Duplicate or corrupted playbook asset.");
    assets.set(entry.path, entry.contents);
  }
  const requireAsset = (name: string) => {
    const contents = assets.get(name);
    if (contents === undefined) throw new Error(`Missing playbook package asset: ${name}`);
    return contents;
  };
  const { spec, rules, prompts, skills, architecture } = await dependencies(manifest, requireAsset(manifest.entrypoint));
  if (manifest.assets.filter(entry => agentPath.test(entry.path)).length !== 1)
    throw new Error("A playbook package must contain one agent definition.");
  const agent = activeAgent(manifest.assets);
  if (!agent?.image || !assets.has(`agents/${agent.id}.yaml`)) throw new Error("Invalid package agent definition.");
  for (const name of assets.keys()) {
    const skill = skillPath.exec(name)?.[1];
    if (skill) validateSkill(requireAsset(name), skill);
    else if (name !== manifest.entrypoint && !rules.has(name) && !agentPath.test(name) && !promptPath.test(name))
      throw new Error("Unexpected playbook package asset path.");
  }
  for (const name of rules) requireAsset(name);
  for (const name of [...agent.skills, ...skills, ...(architecture ? ["architecture-presentation"] : [])])
    requireAsset(`skills/${name}/SKILL.md`);
  for (const prompt of prompts) await promptReference(prompt, manifest.assets);
  return { spec, assets: manifest.assets, entrypoint: manifest.entrypoint,
    conversionRule: (name: string) => {
      const relative = `${path.posix.dirname(manifest.entrypoint)}/${name}`;
      if (!rules.has(relative)) throw new Error("Conversion rule was not declared by the packaged playbook.");
      return requireAsset(relative);
    },
  };
}

export async function packPlaybook(repo: string, entrypoint: string, kind: Manifest["kind"], agent: string) {
  const name = id.parse(path.posix.basename(entrypoint, ".yaml"));
  const core = { id: name, kind, entrypoint };
  const assets = await readRunAssets(repo, path.resolve(repo, entrypoint), agent);
  const book = assets.find(entry => entry.path === entrypoint);
  if (!book) throw new Error("Invalid playbook package entrypoint.");
  const { rules } = await dependencies(core, book.contents);
  assets.push(...await Promise.all([...rules].map(file => readAsset(repo, file))));
  const unique = new Map(assets.map(entry => [entry.path, entry]));
  const sorted = [...unique.values()].sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1);
  const manifest = packageSchema.parse({ ...core, schemaVersion: 1, compatibility: revision, assets: sorted });
  await validateManifest(manifest);
  const bytes = Buffer.from(JSON.stringify(manifest) + "\n");
  if (bytes.length > maxBytes) throw new Error("Playbook package exceeds the byte limit.");
  return { filename: packageName(name), bytes, sha256: digest(bytes) };
}

export async function resolvePlaybookPackage(directory: string, name: string, trustedSha256: string) {
  const expected = hexDigest.parse(trustedSha256);
  const file = path.join(await realpath(directory), packageName(name));
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) throw new Error("Invalid local playbook package file.");
    const bounded = Buffer.alloc(Math.min(info.size + 1, maxBytes + 1));
    let offset = 0;
    while (offset < bounded.length) {
      const { bytesRead } = await handle.read(bounded, offset, bounded.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error("Playbook package changed while reading.");
    bytes = bounded.subarray(0, offset);
  } finally {
    await handle.close();
  }
  if (digest(bytes) !== expected) throw new Error("Playbook package does not match the trusted SHA-256.");
  const manifest = packageSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  if (manifest.id !== name) throw new Error("Local playbook package ID does not match.");
  return validateManifest(manifest);
}
