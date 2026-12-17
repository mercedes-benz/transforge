// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { catalogReference, configuredCatalog } from "../project/catalog-source.ts";
import { resolveProject } from "../project/resolve.ts";
import { playbookDigest, playbookRevision, revisionDigest } from "../project/tenant-catalog.ts";
import { canAct, type Identity } from "./auth.ts";
import { loadLaunchPlaybook } from "./onboarding.ts";
import { body, type JsonRouteResponse } from "./server-http.ts";

const selection = z.strictObject({ revision: playbookRevision, currentDigest: playbookDigest, availableDigest: playbookDigest });

export async function playbookRevisionRoute(req: IncomingMessage, url: URL, user: Identity, repo: string,
  env: NodeJS.ProcessEnv, allowedProject: (project: string) => boolean): Promise<JsonRouteResponse | undefined> {
  const match = /^\/api\/projects\/([a-z][a-z0-9-]{0,39})\/playbooks\/([a-z0-9][a-z0-9-]{0,79})\/revision$/.exec(url.pathname);
  if (!match || (req.method !== "GET" && req.method !== "POST")) return;
  if (!canAct(user, "launch")) return [403, { error: "This role cannot manage project playbook revisions." }];
  const owner = match[1]!, id = match[2]!;
  const catalog = configuredCatalog(env);
  if (!allowedProject(owner) || !catalog) return [404, { error: "Tenant project not found." }];
  const [project, current, template] = await Promise.all([
    catalog.store.project(owner), catalog.store.currentPlaybook(owner, id), loadLaunchPlaybook(repo, id),
  ]);
  if (!project || !current || !template)
    return [404, { error: "No matching bundled revision for this tenant playbook." }];
  const candidate = template.kind === "conversion" ? template.conversion : await loadTwinPlaybook(template.file);
  if (("convert" in candidate) !== ("convert" in current.definition) || ("convert" in candidate) !== ("target" in project))
    return [409, { error: "The bundled playbook has an incompatible kind." }];
  try {
    if ("convert" in candidate && "target" in project) resolveProject(project, candidate);
  } catch {
    return [409, { error: "The bundled playbook is incompatible with this project definition." }];
  }
  const currentDigest = revisionDigest(current.definition);
  const availableDigest = revisionDigest(candidate);
  if (req.method === "GET") return [200, { revision: current.revision,
    availableRevision: current.revision + Number(currentDigest !== availableDigest), currentDigest, availableDigest }];
  const input = selection.safeParse(await body(req, 4096));
  if (!input.success) return [400, { error: "Review both playbook digests before adopting a revision." }];
  if (input.data.revision !== current.revision || input.data.currentDigest !== currentDigest ||
      input.data.availableDigest !== availableDigest)
    return [409, { error: "Playbook revision changed. Reload and review before adopting." }];
  if (currentDigest === availableDigest) return [409, { error: "The project already uses the bundled revision." }];
  const receipt = await catalog.store.adoptPlaybook(owner, id, { revision: current.revision, digest: currentDigest }, candidate, user.subject);
  return receipt ? [201, { ...receipt, reference: catalogReference(catalog.tenant, owner, id, receipt.revision) }] :
    [409, { error: "Playbook revision changed. Reload and review before adopting." }];
}
