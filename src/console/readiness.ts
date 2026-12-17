// Reports launch configuration and current worker preflight evidence without making changes.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { models } from "../engine/run-options.ts";
import { projectSchema } from "../project/schema.ts";
import { containedFile } from "./artifacts.ts";
import type { Identity } from "./auth.ts";
import { projectDefinition } from "./project-directory.ts";
import type { JsonRouteResponse } from "./server-http.ts";

const workerChecks = {
  source: ["Source repository access", "Verify the worker can fetch the pinned source with its repository-scoped read identity."],
  verifier: ["Verifier permissions", "Verify the worker can manage only its restricted verification workloads."],
  registry: ["Candidate registry access", "Verify the worker can publish to the approved candidate repository."],
  npmCache: ["Read-only npm cache", "Verify the worker mounts the reviewed cache read-only and can use it offline."],
  signature: ["Runtime image signature", "Verify the deployed runtime digest against the trusted signing key."],
  admission: ["Kyverno admission", "Verify the runtime passes a server-side dry-run under enforcing image admission."],
} as const;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const imageDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const checkResult = z.enum(["pass", "fail"]);
const receipt = z.strictObject({
  version: z.literal(1), projectSha256: hash, workerImageDigest: imageDigest, observedAt: z.iso.datetime(),
  results: z.strictObject({
    source: checkResult, verifier: checkResult, registry: checkResult, npmCache: checkResult,
    signature: checkResult, admission: checkResult,
  }).partial(),
});
const freshnessMs = 15 * 60_000;
const receiptBytes = 4096;

async function workerEvidence(env: NodeJS.ProcessEnv, id: string, definition: string) {
  const dir = env.TF4_CONSOLE_READINESS_DIR;
  const digest = imageDigest.safeParse(env.TF4_CONSOLE_READINESS_WORKER_DIGEST);
  if (!dir || !path.isAbsolute(dir) || !digest.success) return;
  const file = await containedFile(dir, `${id}.json`);
  if (!file) return;
  try {
    const handle = await open(file);
    let value: unknown;
    try {
      const buffer = Buffer.alloc(receiptBytes + 1);
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead > receiptBytes) return;
      value = JSON.parse(buffer.toString("utf8", 0, bytesRead));
    } finally {
      await handle.close();
    }
    const checked = receipt.safeParse(value);
    if (!checked.success) return;
    const data = checked.data;
    const age = Date.now() - Date.parse(data.observedAt);
    if (age >= 0 && age <= freshnessMs && data.workerImageDigest === digest.data &&
        data.projectSha256 === createHash("sha256").update(definition).digest("hex")) return data;
  } catch { return; }
}

/** Reads the configured launch settings and worker evidence for a project, for Console admins only. */
export async function readinessRoute(url: URL, method: string | undefined, user: Identity,
  repo: string, env: NodeJS.ProcessEnv): Promise<JsonRouteResponse | undefined> {
  if (url.pathname !== "/api/readiness" || method !== "GET") return;
  if (user.role !== "admin") return [403, { error: "Only Console administrators can view setup readiness." }];
  const id = url.searchParams.get("project");
  if (id === null || !/^[a-z][a-z0-9-]{0,39}$/.test(id)) return [400, { error: "Choose a valid project ID." }];
  const file = await projectDefinition(repo, id, env.TF4_PROJECTS_DIR);
  if (!file) return [404, { error: "Project definition not found." }];
  const definition = await readFile(file, "utf8");
  let project: z.infer<typeof projectSchema>;
  try {
    project = projectSchema.parse(parse(definition, { maxAliasCount: 0 }));
  } catch {
    return [422, { error: "A valid conversion project definition is required." }];
  }
  const evidence = await workerEvidence(env, id, definition);
  const checks = (Object.keys(workerChecks) as (keyof typeof workerChecks)[]).map(key => ({
    id: key, label: workerChecks[key][0], status: evidence?.results[key] ?? "unverified", remediation: workerChecks[key][1],
  }));
  const launch = project.launch;
  const budget = project.sourceOnly?.generationBudget;
  return [200, { project: id, observedAt: evidence?.observedAt ?? null, checks: [
    ...checks,
    { id: "models", label: "Configured model defaults", status: launch ?
      (launch.primary === models.primary && launch.secondary === models.secondary ? "pass" : "fail") : "unverified",
    remediation: "Set the approved generation and validation models in the project launch settings." },
    { id: "budget", label: "Configured source-only budget", status: budget ? "pass" : "unverified",
      remediation: "Set a source-only generation budget in the reviewed project configuration." },
  ] }];
}
