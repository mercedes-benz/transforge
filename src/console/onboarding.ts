// Implements onboarding.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { open, readdir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { agentDefinitions } from "../agents/assets.ts";
import { aksAgentImage, localAgentContext } from "../agents/crossplane.ts";
import { loadTwinProject, twinProjectSchema, type TwinCandidateDriver } from "../engine/twin-generation.ts";
import { models, twinRunOptions, projectLaunch } from "../engine/run-options.ts";
import { loadPlaybook } from "../playbook/schema.ts";
import { resolveProject } from "../project/resolve.ts";
import { catalogReference, configuredCatalog, readRunPlaybook, readRunTwinPlaybook } from "../project/catalog-source.ts";
import { approvedForm, conversionFormDriver, conversionFormSecret, legacyAuth, sessionReadySelector } from "../project/legacy-auth.ts";
import { loadProject, projectSchema } from "../project/schema.ts";
import { containedPlaybook, playbookFiles } from "./metadata.ts";
import { recordProjectLaunch } from "./project-receipts.ts";
import { projectDefinition, projectDirectory } from "./project-directory.ts";
import { replayConfiguration } from "./replay-setting.ts";

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const fileId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const kind = z.enum(["conversion", "twin"]);
const exec = promisify(execFile);
/** Create Project. */
export const createProject = z.strictObject({
  kind, name: slug, definition: z.string().min(1).max(16000), source: z.string().min(1).max(500),
  oldApplicationUrl: z.string().max(500),
  legacyAuth: legacyAuth.optional(), sessionReadySelector: sessionReadySelector.optional(),
  target: z.string().min(1).max(500).optional(), launch: projectLaunch.optional(),
});
/** Launch Project. */
export const launchProject = twinRunOptions.extend({ project: slug, playbook: fileId });

type Environment = Record<string, string | undefined>;
const hosts = (value?: string) => new Set((value ?? "").split(",").map(host => host.trim().toLowerCase()).filter(Boolean));
function allowedHttp(input: string, allowlist: Set<string>, protocols: string[], allowQuery = false) {
  try {
    const url = new URL(input);
    if (!protocols.includes(url.protocol) || url.username || url.password || (!allowQuery && url.search) || url.hash) return;
    if (allowlist.has(url.host)) return url;
  } catch { return; }
}

/** Returns permitted Baseline. */
export function permittedBaseline(input: string, env: Environment) {
  const allowlist = hosts(env.TF4_CONSOLE_LEGACY_HOSTS);
  const ordinary = allowedHttp(input, allowlist, ["https:", "http:"]);
  if (ordinary) return ordinary.href;
  const exact = allowedHttp(input, allowlist, ["https:"], true);
  if (exact?.search && env.TF4_CONSOLE_LEGACY_URLS?.split(",").some(value => value.trim() === exact.href)) return exact.href;
}

async function permittedSource(repo: string, source: string, type: z.infer<typeof kind>, env: Environment) {
  if (/^runs\/legacy-sources\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(source) &&
    source.split("/").every(part => part !== "." && part !== "..")) {
    const expected = path.join(repo, source);
    if (await realpath(expected).catch(() => undefined) === expected) return type === "twin" ? source : expected;
  }
  if (type === "conversion") return allowedHttp(source, hosts(env.TF4_CONSOLE_SOURCE_HOSTS), ["https:"])?.href;
}

/** Returns permitted Target. */
export function permittedTarget(input: string, env: Environment) {
  const url = allowedHttp(input, hosts(env.TF4_CONSOLE_SOURCE_HOSTS), ["https:"]);
  if (url && /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(url.pathname) &&
    env.TF4_CONSOLE_TARGET_REPOS?.split(",").some(value => value.trim() === url.href)) return url.href;
}

/** Save Project. */
export async function saveProject(repo: string, input: z.infer<typeof createProject>, env: Environment, record = recordProjectLaunch,
  drivers?: ReadonlyMap<string, TwinCandidateDriver>) {
  const [source, oldApplicationUrl] = await Promise.all([permittedSource(repo, input.source, input.kind, env),
    permittedBaseline(input.oldApplicationUrl, env)]);
  if (!source || !oldApplicationUrl) return;
  if (input.kind !== "conversion" && (input.target || input.launch)) return;
  const target = input.target && permittedTarget(input.target, env);
  if (input.target && !target) return;
  let raw: unknown;
  try { raw = parse(input.definition, { maxAliasCount: 0 }); } catch { return; }
  const supplied = z.object({ source: z.object({ commit: z.string() }) }).passthrough().safeParse(raw);
  if (!supplied.success || "assetPolicyApproval" in supplied.data || "legacyDecisions" in supplied.data ||
      "parityThreshold" in supplied.data) return;
  const candidate = { ...supplied.data, name: input.name, source: { repo: source, commit: supplied.data.source.commit }, oldApplicationUrl,
    ...(input.legacyAuth && { legacyAuth: input.legacyAuth }),
    ...(input.sessionReadySelector && { sessionReadySelector: input.sessionReadySelector }) };
  const twin = input.kind === "twin" ? twinProjectSchema.safeParse(candidate) : undefined;
  const newProject = twin ?? projectSchema.safeParse({ ...candidate, launch: input.launch,
      target: { repo: target || path.join(repo, "runs", "project-targets", `${input.name}.git`), branch: "main" } });
  if (!newProject.success) return;
  if (twin?.success && twin.data.legacyAuth &&
      (!drivers?.get(twin.data.deployment.driver ?? "")?.formAuth || !approvedForm(twin.data, env))) return;
  if (!twin && newProject.data.legacyAuth?.type === "form" &&
      !conversionFormSecret({ ...newProject.data, legacyAuth: newProject.data.legacyAuth }, env)) return;
  let initialPlaybook;
  if (input.launch) {
    const book = await loadLaunchPlaybook(repo, input.launch.playbook);
    const project = projectSchema.safeParse(newProject.data);
    if (book?.kind !== "conversion" || !project.success) return;
    if (input.launch.operator.authMode === "interactive-novnc" && !project.data.sessionReadySelector) return;
    const parity = book.conversion.interactiveParity;
    if (parity && (!parity.remoteOnly || target || input.launch.operator.authMode === "interactive-novnc") &&
        (!project.data.parityReadOnlyPaths?.length || input.launch.operator.authMode !== "interactive-novnc")) return;
    if (input.launch.operator.computeProfile !== "dev-local") return;
    try { resolveProject(project.data, book.conversion); } catch { return; }
    initialPlaybook = book.conversion;
  }
  const catalog = configuredCatalog(env);
  if (catalog) {
    if (await projectDefinition(repo, input.name, env.TF4_PROJECTS_DIR)) return "exists";
    return await catalog.store.createProject(newProject.data, initialPlaybook) ? "created" : "exists";
  }
  const projects = projectDirectory(repo, env.TF4_PROJECTS_DIR);
  if (await realpath(projects) !== projects) return;
  const file = await open(path.join(projects, `${input.name}.yaml`), "wx", 0o644).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  if (!file) return "exists";
  try {
    await file.writeFile(stringify(newProject.data));
    if (input.launch) await record(projectSchema.parse(newProject.data));
  } catch (error) {
    await unlink(path.join(projects, `${input.name}.yaml`));
    throw error;
  } finally { await file.close(); }
  return "created";
}

/** Load Launch Project. */
export async function loadLaunchProject(repo: string, id: string, preferred?: z.infer<typeof kind>, external?: string, env = process.env) {
  if (!slug.safeParse(id).success) return;
  const catalog = configuredCatalog(env);
  const definition = await catalog?.store.project(id);
  if (catalog && definition) {
    const file = catalogReference(catalog.tenant, id);
    if ("target" in definition) return preferred !== "twin" ? { id, kind: "conversion" as const, file, ...definition } : undefined;
    return preferred !== "conversion" ? { id, kind: "twin" as const, file, ...definition } : undefined;
  }
  const file = await projectDefinition(repo, id, external);
  if (!file) return;
  const conversion = preferred !== "twin" ? await loadProject(file).catch(() => undefined) : undefined;
  if (conversion) return { id, kind: "conversion" as const, file, ...conversion };
  const twin = preferred !== "conversion" ? await loadTwinProject(file).catch(() => undefined) : undefined;
  if (twin) return { id, kind: "twin" as const, file, ...twin };
}

/** Load Launch Playbook. */
export async function loadLaunchPlaybook(repo: string, id: string, owner?: string, env = process.env) {
  if (!fileId.safeParse(id).success) return;
  const catalog = owner ? configuredCatalog(env) : undefined;
  const current = catalog && owner ? await catalog.store.currentPlaybook(owner, id) : undefined;
  if (catalog && owner && current) {
    const { definition, revision } = current;
    const file = catalogReference(catalog.tenant, owner, id, revision);
    if ("convert" in definition) return { id, title: definition.title, kind: "conversion" as const, file, conversion: definition };
    if (definition.generation) return { id, title: definition.title, kind: "twin" as const, file,
      allowUnavailableLegacyRuntime: definition.allowUnavailableLegacyRuntime };
    return;
  }
  const file = await containedPlaybook(repo, id);
  if (!file) return;
  const conversion = await loadPlaybook(file).catch(() => undefined);
  if (conversion) return { id, title: conversion.title, kind: "conversion" as const, file, conversion };
  const twin = await loadTwinPlaybook(file).catch(() => undefined);
  if (twin?.generation) return { id, title: twin.title, kind: "twin" as const, file,
    allowUnavailableLegacyRuntime: twin.allowUnavailableLegacyRuntime };
}

/** Returns matching Launch. */
export async function matchingLaunch(repo: string, projectId: string, playbookId: string, external?: string, env = process.env) {
  const [project, book] = await Promise.all([loadLaunchProject(repo, projectId, undefined, external, env), loadLaunchPlaybook(repo, playbookId, projectId, env)]);
  if (!project || !book || project.kind !== book.kind) return;
  if (project.kind === "conversion" && book.kind === "conversion") {
    try { resolveProject(project, book.conversion); } catch { return; }
  }
  return { kind: project.kind, project: project.file, playbook: book.file,
    legacyAuth: project.legacyAuth, oldApplicationUrl: project.oldApplicationUrl,
    formDriver: project.kind === "twin" ? project.deployment.driver : conversionFormDriver, name: project.name,
    allowUnavailableLegacyRuntime: book.kind === "twin" && book.allowUnavailableLegacyRuntime,
    ...(project.kind === "conversion" ? { target: project.target.repo, sessionReadySelector: project.sessionReadySelector, sessionForm: project.sessionForm,
      sourceOnly: Boolean(project.sourceOnly && book.kind === "conversion" && book.conversion.tracks && book.conversion.spec?.nfrSchema) } : {}) };
}

export const createPlaybook = z.strictObject({ project: slug, id: fileId, template: fileId });
export async function savePlaybook(repo: string, input: z.infer<typeof createPlaybook>, env: Environment) {
  const catalog = configuredCatalog(env);
  if (!catalog) return;
  const [project, book] = await Promise.all([catalog.store.project(input.project), loadLaunchPlaybook(repo, input.template)]);
  if (!project || !book || ("target" in project) !== (book.kind === "conversion")) return;
  const template = book.kind === "conversion" ? await readRunPlaybook(book.file) : await readRunTwinPlaybook(book.file);
  return await catalog.store.createPlaybook(input.project, { ...template, id: input.id }) ? "created" : "exists";
}

/** Launch Agent. */
export async function launchAgent(repo: string) {
  return (await agentDefinitions(repo)).find(agent => agent.id === "codex" && agent.runtime === "codex" && agent.image);
}

async function inspectKindImage(node: string, image: string) {
  const label = await exec("docker", ["inspect", "--type", "container", "--format",
    '{{index .Config.Labels "io.x-k8s.kind.cluster"}}', node], { timeout: 5000 });
  if (label.stdout.trim() !== localAgentContext().slice("kind-".length)) return false;
  const { stdout } = await exec("docker", ["exec", node, "crictl", "inspecti", image], { timeout: 5000 });
  const { status } = z.object({ status: z.object({ repoTags: z.array(z.string()).nullish(),
    repoDigests: z.array(z.string()).nullish() }) }).parse(JSON.parse(stdout));
  return (image.includes("@") ? status.repoDigests : status.repoTags)?.includes(image) ?? false;
}

/** Returns runtime Image Ready. */
export async function runtimeImageReady(image: string, readNodes = async () =>
  (await exec("kubectl", ["--context", localAgentContext(), "get", "nodes", "-o", "json"], { timeout: 5000 })).stdout,
  inspect = inspectKindImage) {
  try {
    const nodes = z.object({ items: z.array(z.object({
      metadata: z.object({ name: z.string() }).optional(),
      status: z.object({ images: z.array(z.object({ names: z.array(z.string()).nullish() })).optional() }),
    })) })
      .parse(JSON.parse(await readNodes()));
    if (nodes.items.some(node => node.status.images?.some(item => item.names?.includes(image) || item.names?.includes(`docker.io/${image}`)))) return true;
    if (!/^(?:docker\.io\/)?tf4\/agent-[a-z0-9-]+(?::\d+\.\d+\.\d+|@sha256:[a-f0-9]{64})$/.test(image)) return false;
    const nodeName = new RegExp(`^${localAgentContext().slice("kind-".length)}-(?:control-plane|worker)\\d*$`);
    const truncated = nodes.items.flatMap(node => node.status.images?.length === 50 &&
      node.metadata && nodeName.test(node.metadata.name) ? [node.metadata.name] : []);
    return (await Promise.all(truncated.map(name =>
      inspect(name, image.startsWith("docker.io/") ? image : `docker.io/${image}`).catch(() => false)))).some(Boolean);
  } catch { return false; }
}

async function ids(dir: string) {
  return (await readdir(dir, { withFileTypes: true })).filter(item => item.isFile() && item.name.endsWith(".yaml"))
    .map(item => item.name.slice(0, -5)).sort();
}

/** Uses deployment-provisioned digests on AKS, where the agents pool may be at zero nodes. */
export function launchImageConfigured(image: string, env: Environment) {
  const configured = env.TF4_AGENT_WORKSPACE === "ephemeral" && env.TF4_AGENT_COMPOSITION;
  return configured || env.TF4_CONSOLE_QUEUE_ONLY === "1" ?
    Promise.resolve(Boolean(configured && aksAgentImage(image, env))) : runtimeImageReady(image);
}

export async function catalogProjects(repo: string, env: Environment, allowed = (_id: string) => true) {
  const external = env.TF4_PROJECTS_DIR ?? process.env.TF4_PROJECTS_DIR;
  const catalog = configuredCatalog(env);
  const groups = await Promise.all([ids(projectDirectory(repo, "")), ...(external ? [ids(projectDirectory(repo, external))] : []), catalog?.store.projectIds() ?? []]);
  const projectIds = [...new Set(groups.flat())].sort().filter(allowed);
  return (await Promise.all(projectIds.map(id => loadLaunchProject(repo, id, undefined, external, env)))).filter(project => project !== undefined);
}

/** Returns onboarding Catalog. */
export async function onboardingCatalog(repo: string, env: Environment = {}, ready = (image: string) => launchImageConfigured(image, env)) {
  const catalog = configuredCatalog(env);
  const [projects, playbookIds, agents] = await Promise.all([
    catalogProjects(repo, env),
    playbookFiles(repo, ".yaml").then(files => [...files.keys()].sort()), agentDefinitions(repo),
  ]);
  const playbooks = (await Promise.all(playbookIds.map(id => loadLaunchPlaybook(repo, id)))).filter(book => book !== undefined);
  const owned = catalog ? (await Promise.all(projects.filter(project => project.file.startsWith("tf4-catalog:")).map(async project =>
    (await Promise.all((await catalog.store.playbookIds(project.id)).map(async id => {
      const book = await loadLaunchPlaybook(repo, id, project.id, env);
      return book && { ...book, project: project.id };
    }))).filter(book => book !== undefined)))).flat() : [];
  return {
    projects: projects.map(project => ({
      id: project.id, name: project.name, kind: project.kind, source: project.source.repo, oldApplicationUrl: project.oldApplicationUrl,
      legacyAuth: project.legacyAuth?.type,
      ...(project.kind === "conversion" ? { launch: project.launch, legacyInventory: Boolean(project.legacyInventory),
        sourceOnly: Boolean(project.sourceOnly),
        target: project.target.repo.startsWith("https://") ? project.target.repo : undefined } : {}),
      baseline: project.oldApplicationUrl ? undefined : permittedBaseline(env[project.kind === "twin" ? "TF4_CONSOLE_TWIN_BASELINE" : "TF4_CONSOLE_CONVERSION_BASELINE"] ?? "", env),
    })),
    playbooks: [...playbooks, ...owned].map(book => ({ id: book.id, title: book.title, kind: book.kind,
      ...("project" in book && { project: book.project }),
      allowUnavailableLegacyRuntime: book.kind === "twin" && book.allowUnavailableLegacyRuntime })), models,
    liveReplay: replayConfiguration(env),
    computeProfiles: [{ id: "dev-local", enabled: true }, { id: "cloud-burst", enabled: false,
      reason: "Azure CLI sign-in does not configure workers. Waiting for a ready tf4-burst namespace and pullable images on AKS." }],
    agents: await Promise.all(agents.map(async ({ id, label, runtime, image }) => ({ id, label, runtime,
      enabled: id === "codex" && runtime === "codex" && !!image && await ready(image),
      ...(runtime === "claude-code" ? { disabledReason: "credential missing" } : {}) }))),
  };
}
