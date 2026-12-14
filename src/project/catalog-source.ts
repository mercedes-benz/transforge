// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { stringify } from "yaml";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { loadTwinProject, twinProjectSchema } from "../engine/twin-project.ts";
import { loadPlaybook } from "../playbook/schema.ts";
import { loadProject, projectSchema } from "./schema.ts";
import { catalogTenant, playbookRevision, revisionContents, tenantCatalog } from "./tenant-catalog.ts";

export function configuredCatalog(env = process.env) {
  const tenant = env.TF4_CATALOG_TENANT;
  if (tenant === undefined) return;
  if (env.TF4_AGENT_NAMESPACE?.startsWith("tf4-tenant-") && env.TF4_AGENT_NAMESPACE !== tenant)
    throw new Error("Catalog tenant does not match the deployment tenant.");
  return { tenant: catalogTenant.parse(tenant), store: tenantCatalog(tenant, env.TF4_DATABASE_URL) };
}

export function catalogReference(tenant: string, project: string, playbook?: string, revision = 0) {
  return `tf4-catalog:${tenant}/${project}${playbook ? "/" + playbook + (revision ? "@" + revision : "") : ""}`;
}

export function parseCatalogReference(file: string) {
  if (!file.startsWith("tf4-catalog:")) return;
  const match = /^tf4-catalog:(tf4-tenant-[a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z][a-z0-9-]{0,39})(?:\/([a-z0-9][a-z0-9-]{0,79})(?:@([1-9][0-9]{0,9}))?)?$/.exec(file);
  if (!match || !catalogTenant.safeParse(match[1]).success) throw new Error("Invalid catalog definition reference.");
  return { tenant: match[1]!, project: match[2]!, playbook: match[3], revision: playbookRevision.parse(Number(match[4] ?? 0)) };
}

export function catalogOwner(file: string, env = process.env) {
  const ref = parseCatalogReference(file);
  return ref && !ref.playbook && ref.tenant === configuredCatalog(env)?.tenant ? ref.project : undefined;
}

export function assertCatalogPair(projectFile: string, playbookFile: string) {
  const book = parseCatalogReference(playbookFile), project = parseCatalogReference(projectFile);
  if (book && (!book.playbook || !project || project.playbook || book.tenant !== project.tenant || book.project !== project.project))
    throw new Error("Catalog playbook is not owned by the selected project.");
}

async function catalogDefinition(file: string, playbook: boolean, env = process.env) {
  const ref = parseCatalogReference(file);
  if (!ref) return;
  const catalog = configuredCatalog(env);
  if (catalog?.tenant !== ref.tenant || Boolean(ref.playbook) !== playbook)
    throw new Error("Catalog definition is outside this tenant or has an invalid kind.");
  const definition = ref.playbook ? await catalog.store.playbook(ref.project, ref.playbook, ref.revision) : await catalog.store.project(ref.project);
  if (!definition) throw new Error("Catalog definition not found.");
  return definition;
}

export async function catalogPlaybookContents(file: string, env = process.env) {
  const definition = await catalogDefinition(file, true, env);
  return definition && (parseCatalogReference(file)?.revision ? revisionContents(definition) : stringify(definition));
}

export async function readRunProject(file: string, env = process.env) {
  const definition = await catalogDefinition(file, false, env);
  return definition ? projectSchema.parse(definition) : loadProject(file);
}

export async function readRunTwinProject(file: string, env = process.env) {
  const definition = await catalogDefinition(file, false, env);
  return definition ? twinProjectSchema.parse(definition) : loadTwinProject(file);
}

export async function readRunPlaybook(file: string, recorded?: string, env = process.env) {
  return loadPlaybook(file, recorded ?? await catalogPlaybookContents(file, env));
}

export async function readRunTwinPlaybook(file: string, recorded?: string, env = process.env) {
  return loadTwinPlaybook(file, recorded ?? await catalogPlaybookContents(file, env));
}
