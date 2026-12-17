// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { configuredCatalog } from "../project/catalog-source.ts";
import { playbookDigest, revisionDigest } from "../project/tenant-catalog.ts";
import { canAct, type Identity } from "./auth.ts";
import { body, type JsonRouteResponse } from "./server-http.ts";

const selection = z.strictObject({ minSsim: z.number().min(0.5).max(1).nullable(), currentDigest: playbookDigest });

/** Reads or sets the audited minimum screen SSIM of a conversion project; new runs freeze it at launch. */
export async function parityThresholdRoute(req: IncomingMessage, url: URL, user: Identity, env: NodeJS.ProcessEnv,
  allowedProject: (project: string) => boolean): Promise<JsonRouteResponse | undefined> {
  const match = /^\/api\/projects\/([a-z][a-z0-9-]{0,39})\/parity-threshold$/.exec(url.pathname);
  if (!match || (req.method !== "GET" && req.method !== "POST")) return;
  const id = match[1]!;
  const catalog = configuredCatalog(env);
  if (!allowedProject(id) || !catalog) return [404, { error: "Tenant project not found." }];
  if (!canAct(user, req.method === "GET" ? "launch" : "approve"))
    return [403, { error: req.method === "GET" ? "This role cannot view the parity threshold." : "Changing the parity threshold requires an approver." }];
  const project = await catalog.store.project(id);
  if (!project || !("target" in project)) return [404, { error: "Conversion project not found." }];
  const playbook = project.launch ? await catalog.store.currentPlaybook(id, project.launch.playbook) : undefined;
  const view = (current: typeof project) => {
    const playbookMinSsim = playbook && "convert" in playbook.definition ? playbook.definition.interactiveParity?.minSsim ?? null : null;
    const override = current.parityThreshold;
    return { projectMinSsim: override?.minSsim ?? null, playbookMinSsim, effectiveMinSsim: override?.minSsim ?? playbookMinSsim,
      digest: revisionDigest(current), by: override?.by ?? null, at: override?.at ?? null };
  };
  if (req.method === "GET") return [200, view(project)];
  const input = selection.safeParse(await body(req, 1024));
  if (!input.success) return [400, { error: "Enter a minimum between 0.5 and 1 and the reviewed digest." }];
  if (input.data.currentDigest !== revisionDigest(project)) return [409, { error: "The project changed. Reload before changing the threshold." }];
  const result = await catalog.store.setProjectParityThreshold(id, input.data.currentDigest, input.data.minSsim, user.subject);
  if (!result) return [409, { error: "The project changed. Reload before changing the threshold." }];
  const updated = { ...project, parityThreshold: input.data.minSsim === null ? undefined : { minSsim: input.data.minSsim, by: user.subject, at: result.at } };
  return [200, { ...view(updated), digest: result.digest }];
}
