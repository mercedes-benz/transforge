// Grants workspace takeover authority only from explicit OIDC project entitlements.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { z } from "zod";

const project = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const mapping = z.record(project, z.array(z.string().min(1).max(256).refine(value => !/[\s,;]/.test(value))).min(1));
export const projectAdminGrant = z.object({
  projects: z.array(project).max(32),
  configuration: z.string().regex(/^[a-f0-9]{64}$/),
});

export function oidcEntitlements(claims: Record<string, unknown>, names: string[]) {
  return new Set(names.flatMap(name => {
    const value = claims[name];
    return (Array.isArray(value) ? value : [value]).flatMap(entry =>
      typeof entry === "string" ? entry.split(/[\s,;]+/).filter(Boolean).map(item => item.toUpperCase()) : []);
  }));
}

export function projectAdminAuthorization(value: string | undefined, claimNames: string[]) {
  const definitions = Object.entries(mapping.parse(value === undefined ? {} : JSON.parse(value)))
    .map(([name, entitlements]) => [name, [...new Set(entitlements.map(item => item.toUpperCase()))].sort()] as const)
    .sort(([left], [right]) => left.localeCompare(right));
  if (definitions.length > 32) throw new Error("Too many workspace project-admin mappings.");
  const configuration = createHash("sha256").update(JSON.stringify([definitions, [...new Set(claimNames)].sort()])).digest("hex");
  const projects = new Set(definitions.map(([name]) => name));
  return {
    enabled: projects.size > 0,
    grant(claims: Record<string, unknown>) {
      const entitlements = oidcEntitlements(claims, claimNames);
      const allowed = definitions.filter(([, required]) => required.some(item => entitlements.has(item))).map(([name]) => name);
      return allowed.length ? { configuration, projects: allowed } : undefined;
    },
    allows(name: string, grant: z.infer<typeof projectAdminGrant> | undefined) {
      return projects.has(name) && grant?.configuration === configuration && grant.projects.includes(name);
    },
  };
}
