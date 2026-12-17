// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { z } from "zod";
import type { Identity } from "./auth.ts";
import { runId } from "./artifacts.ts";
import { projectDirectory } from "./project-directory.ts";
import { catalogOwner } from "../project/catalog-source.ts";

const project = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const grants = z.array(z.strictObject({
  mode: z.enum(["gateway", "oidc", "local"]), subject: z.string().min(1).max(128), projects: z.array(project).min(1).max(100),
})).min(1).max(500);

export function projectOwner(repo: string, file?: string, external = process.env.TF4_PROJECTS_DIR, env = process.env) {
  if (!file) return;
  if (file.startsWith("tf4-catalog:")) return catalogOwner(file, env);
  const absolute = path.resolve(repo, file);
  if ([projectDirectory(repo, ""), projectDirectory(repo, external)].includes(path.dirname(absolute)))
    return project.safeParse(path.basename(absolute, ".yaml")).success && absolute.endsWith(".yaml")
      ? path.basename(absolute, ".yaml") : undefined;
}

export function configuredTenantAccess(env: NodeJS.ProcessEnv) {
  const policy = env.TF4_CONSOLE_PROJECT_GRANTS === undefined ? undefined : grants.parse(JSON.parse(env.TF4_CONSOLE_PROJECT_GRANTS));
  return {
    scoped: policy !== undefined,
    allows(user: Identity, owner?: string) {
      return !policy || Boolean(owner && policy.some(grant =>
        grant.mode === user.mode && grant.subject === user.subject && grant.projects.includes(owner)));
    },
  };
}

export function apiRunId(pathname: string) {
  return runId.safeParse(/^\/api\/runs\/([^/]+)(?:\/|$)/.exec(pathname)?.[1]).data;
}
