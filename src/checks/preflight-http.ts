// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { workloadIdentity } from "../../modules/workload-identity.mjs";
import { azureOpenAi } from "../agents/azure-openai.ts";
import { clientAccessToken } from "../../modules/twin-iam-keycloak/index.ts";
import type { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";

const key = z.string().regex(/^[A-Z][A-Z0-9_]{0,100}$/);
const route = z.string().max(500).regex(/^\/(?!\/)[^\\\s#]*$/)
  .refine(value => Array.from(value).every(character => character.charCodeAt(0) > 32));
export const roleId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const auth = key.or(z.literal("playbook-client"));
export const httpPlan = {
  legacyOrigin: key, releaseHealthUrl: key,
  legacyReady: route, setupPaths: z.array(route).nonempty(),
  releaseStatus: z.string().min(1).max(80).optional(),
  roleProbeId: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/),
  roles: z.record(roleId, z.strictObject({ legacy: key, target: auth })).refine(value => Object.keys(value).length > 0),
};
type DeclaredHttpPlan = z.infer<z.ZodObject<typeof httpPlan>>;
type HttpPlan = DeclaredHttpPlan & { rolePaths: { legacy: string; target: string }; roleResultArrays: string[] };
type Iam = { issuer: string; clients: Record<string, { clientId: string; secret: string }> };

export function resolveFixturePlan(plan: DeclaredHttpPlan, playbook: Awaited<ReturnType<typeof loadTwinPlaybook>>): HttpPlan {
  const probes = playbook.api.filter(probe => probe.id === plan.roleProbeId);
  const probe = probes[0];
  if (probes.length !== 1 || !probe || probe.method !== "GET") throw new Error("Preflight requires one read-only playbook role probe.");
  if (Object.keys(plan.roles).sort().join(",") !== Object.keys(playbook.iam.clients).sort().join(","))
    throw new Error("Preflight auth profiles must cover the playbook IAM roles exactly.");
  const paths = typeof probe.path === "string" ? { legacy: probe.path, target: probe.path } : probe.path;
  const rolePaths = z.strictObject({ legacy: route, target: route }).parse(paths);
  return { ...plan, rolePaths, roleResultArrays: probe.compareArrayCounts };
}

export function required(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name];
  if (!value) throw new Error(`Missing setting: ${name}.`);
  return value;
}

function url(value: string, httpsOnly = false) {
  const parsed = new URL(value);
  if (!["http:", "https:"].includes(parsed.protocol) || (httpsOnly && parsed.protocol !== "https:") ||
      parsed.username || parsed.password || parsed.search || parsed.hash)
    throw new Error("Invalid preflight URL.");
  return parsed;
}

function authHeader(value: string) {
  if (!/^(?:Basic|Bearer) [a-zA-Z0-9._~+/=-]+$/.test(value))
    throw new Error("Invalid synthetic role authorization header.");
  return value;
}

const options = () => ({ redirect: "manual" as const, signal: AbortSignal.timeout(10_000) });

export async function checkReleaseHealth(plan: HttpPlan, env: NodeJS.ProcessEnv, report: (stage: string, data: object) => void,
  request = fetch) {
  const health = url(required(env, plan.releaseHealthUrl));
  const release = await request(health, options());
  if (release.status !== 200 || (plan.releaseStatus !== undefined &&
    z.object({ status: z.string() }).parse(await release.json()).status !== plan.releaseStatus))
    throw new Error("Release health failed.");
  if (plan.releaseStatus === undefined) await release.body?.cancel();
  report("release-health", { status: 200 });
}

export async function checkLegacyReadiness(plan: HttpPlan, env: NodeJS.ProcessEnv,
  report: (stage: string, data: object) => void, request = fetch) {
  const legacy = url(required(env, plan.legacyOrigin));
  let location = new URL(plan.legacyReady, legacy);
  let ready = false;
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (location.origin !== legacy.origin || location.username || location.password ||
      plan.setupPaths.some(prefix => decodeURIComponent(location.pathname).toLowerCase().startsWith(prefix.toLowerCase())))
      throw new Error("Legacy readiness redirected to setup or outside the fixture origin.");
    const response = await request(location, options());
    await response.body?.cancel();
    if (response.status === 200) { ready = true; break; }
    const next = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !next) break;
    location = new URL(next, location);
  }
  if (!ready) throw new Error("Legacy readiness failed.");
  report("legacy-readiness", { status: 200 });
}

export async function checkFixtureRoles(plan: HttpPlan, iam: Iam, env: NodeJS.ProcessEnv,
  report: (stage: string, data: object) => void, sides: Array<"legacy" | "target">, request = fetch) {
  let configured = true;
  for (const [role, binding] of [["anonymous", undefined] as const, ...Object.entries(plan.roles)]) {
    for (const side of sides) {
      const origin = url(required(env, side === "legacy" ? plan.legacyOrigin : plan.releaseHealthUrl));
      let authorization: string | undefined;
      const credential = binding?.[side];
      const notConfigured = () => {
        configured = false;
        report("fixture-role", { role, side, status: "not-configured" });
      };
      if (side === "target" && credential === "playbook-client") {
        const client = iam.clients[role];
        if (!client || !env[iam.issuer] || !env[client.clientId] || !env[client.secret]) {
          notConfigured();
          continue;
        }
        authorization = `Bearer ${await clientAccessToken(url(required(env, iam.issuer)),
          required(env, client.clientId), required(env, client.secret))}`;
      } else if (credential) {
        if (!env[credential]) {
          notConfigured();
          continue;
        }
        authorization = authHeader(required(env, credential));
      }
      const response = await request(new URL(plan.rolePaths[side], origin), {
        ...options(), headers: { accept: "application/json", ...(authorization && { authorization }) },
      });
      report("fixture-role", { role, side, status: response.status });
      if (response.status !== (binding ? 200 : 401)) throw new Error("Fixture role probe failed.");
      if (binding && plan.roleResultArrays.length) {
        const result = z.record(z.string(), z.unknown()).parse(await response.json());
        if (!plan.roleResultArrays.every(field => Array.isArray(result[field])))
          throw new Error("Role probe returned an unexpected response.");
      } else await response.body?.cancel();
    }
  }
  if (!configured) throw new Error("One or more fixture role profiles are not configured.");
}

const tool = z.looseObject({ type: z.string().regex(/^[a-z][a-z0-9_]*$/) });
const capture = z.strictObject({
  image: z.string(), model: z.string(), mode: z.enum(["stock", "function-only"]), tools: z.array(tool).min(1).max(100),
});

export class ModelToolRejection extends Error {
  constructor(readonly status: number, readonly toolsParameter: boolean) { super("Model route rejected the probe."); }
}

export async function checkModelTools(env: NodeJS.ProcessEnv, image: string, model: string, approvedHosts: string[],
  stockRequiresCustom: boolean, request = fetch, azureToken = () => workloadIdentity("openai", env)()) {
  const mode = z.enum(["stock", "function-only"]).parse(env.CODEX_TOOL_MODE ?? "stock");
  if (env.CODEX_TOOL_MODE === "stock") throw new Error("Stock Codex mode must be unset.");
  const azure = azureOpenAi("codex", "primary", env);
  const base = url(azure ? azure.endpoint + "/openai/v1" : env.CODEX_RESPONSES_BASE_URL || required(env, "CODEX_BASE_URL"), true);
  if (!approvedHosts.includes(base.hostname)) throw new Error("Model route is not in the approved DNS configuration.");
  const target = new URL(`${base.href.replace(/\/$/, "")}/responses`);
  if (!azure && env.CODEX_API_VERSION !== undefined)
    target.searchParams.set("api-version", z.string().regex(/^\d{4}-\d{2}-\d{2}(?:-preview)?$(?![\s\S])/).parse(env.CODEX_API_VERSION));
  const schema = capture.parse(JSON.parse(required(env, "TF4_PREFLIGHT_MODEL_SCHEMA")));
  const custom = schema.tools.some(entry => entry.type === "custom");
  if (schema.image !== image || schema.model !== model || schema.mode !== mode ||
    (mode === "function-only" && custom) || (mode === "stock" && stockRequiresCustom && !custom))
    throw new Error("Tool schema capture does not match the planned Codex image, model, or tool mode.");
  const key = azure ? await azureToken() : required(env, "TF4_PREFLIGHT_MODEL_API_KEY");
  const response = await request(target, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: azure?.deployment ?? model, input: "Reply OK.", max_output_tokens: 16, tools: schema.tools, tool_choice: "none", store: false }),
  });
  const status = z.object({ status: z.enum(["completed", "incomplete"]) });
  if (!response.ok) {
    const details = z.object({ error: z.object({ param: z.literal("tools") }) });
    throw new ModelToolRejection(response.status, details.safeParse(await response.json().catch(() => undefined)).success);
  }
  if (!status.safeParse(await response.json()).success) throw new Error("Model route did not complete the probe.");
  return { status: response.status, toolCount: schema.tools.length };
}
