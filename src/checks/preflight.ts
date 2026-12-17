// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { parse } from "yaml";
import { z } from "zod";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { readRunAssets, recordedPlaybook } from "../agents/assets.ts";
import { inspectLaunchCapacity } from "../agents/cluster-admission.ts";
import { agentNamespace, kubectl } from "../agents/crossplane.ts";
import { verifyAgentEgressDns } from "../agents/egress-dns.ts";
import { legacyUnavailableReason, models } from "../engine/run-options.ts";
import { loadTwinProject, twinGenerationConfig } from "../engine/twin-generation.ts";
import { approvedFormSecret } from "../project/legacy-auth.ts";
import { checkPlaybookCatalog } from "./playbook-catalog.ts";
import { checkFixtureRoles, checkLegacyReadiness, checkModelTools, checkReleaseHealth, httpPlan, ModelToolRejection, required, resolveFixturePlan, roleId } from "./preflight-http.ts";
import { dryRunTurns, preflightBrowserTurns, replayPreparation, reportLegacySkips } from "./preflight-workflow.ts";

const envKey = z.string().regex(/^[A-Z][A-Z0-9_]{0,100}$/);
const planSchema = z.strictObject({
  playbook: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/), workerAccount: envKey,
  stockRequiresCustom: z.boolean().default(false),
  ...httpPlan,
  browser: z.array(z.strictObject({
    label: roleId, mode: z.enum(["scripted", "stagehand"]), image: z.string().regex(/^tf4\/agent-controller-browser:[0-9]+\.[0-9]+\.[0-9]+$/),
    budget: z.number().int().positive(), timeout: z.number().int().min(1).max(3600), secret: envKey.optional(),
  })).max(20),
}).refine(plan => !Object.hasOwn(plan.roles, "anonymous") && new Set(plan.browser.map(turn => turn.label)).size === plan.browser.length);

async function main() {
  let phase = "configuration";
  const report = (stage: string, data: object) => console.log(JSON.stringify({ stage, ...data }));
  try {
    const { values } = parseArgs({ options: { project: { type: "string" }, catalog: { type: "boolean" }, "skip-legacy": { type: "boolean" },
      "no-model": { type: "boolean" }, "allow-salvage-job": { type: "boolean" },
      "legacy-runtime-unavailable": { type: "string" } } });
    if (values.catalog) {
      const playbooks = await checkPlaybookCatalog(process.cwd());
      report("playbook-catalog", { passed: true, playbooks });
      return;
    }
    const unavailable = legacyUnavailableReason.optional().parse(values["legacy-runtime-unavailable"]);
    const skipLegacy = values["skip-legacy"] === true || Boolean(unavailable);
    const noModel = values["no-model"] === true;
    const allowSalvageJob = values["allow-salvage-job"] === true;
    if (unavailable && !allowSalvageJob) throw new Error("Legacy runtime unavailable preflight requires --allow-salvage-job.");
    const diagnostic = skipLegacy || noModel;
    let failed = false;
    const check = async <T>(stage: string, action: () => Promise<T>) => {
      phase = stage;
      try { return await action(); }
      catch (error) {
        if (!diagnostic) throw error;
        failed = true;
        report(stage, { passed: false });
        return undefined;
      }
    };
    const name = roleId.parse(values.project);
    const env = process.env;
    const repo = process.cwd();
    if (env.TF4_AGENT_WORKSPACE !== "ephemeral" || env.TF4_TWIN_GATE_EXECUTOR !== "kubernetes" || !env.TF4_AGENT_COMPOSITION)
      throw new Error("Run inside the configured Kubernetes worker.");
    const plan = planSchema.parse(parse(await readFile(path.join(repo, "projects", `${name}.preflight.yaml`), "utf8")));
    const projectFile = path.join(repo, "projects", `${name}.yaml`);
    const playbookFile = path.join(repo, "playbooks", `${plan.playbook}.yaml`);
    const project = await loadTwinProject(projectFile);
    const playbook = await loadTwinPlaybook(playbookFile);
    if (project.name !== name || playbook.id !== plan.playbook || !playbook.generation)
      throw new Error("Project and playbook must match the preflight plan.");
    if (unavailable && !playbook.allowUnavailableLegacyRuntime)
      throw new Error("The playbook does not allow validation without the legacy runtime.");
    const auth = project.legacyAuth;
    const formSecret = auth && ("keyVaultSecret" in auth ? approvedFormSecret(project, env) : auth.secretName);
    if (!unavailable && auth && !formSecret) throw new Error("The legacy form credential binding is not approved.");
    const browser = preflightBrowserTurns(plan.browser, unavailable)
      .map(turn => ({ ...turn, secretName: auth && "keyVaultSecret" in auth ? formSecret : turn.secret ? required(env, turn.secret) : formSecret }));
    const databaseUrl = required(env, "TF4_DATABASE_URL");
    phase = "worker identity";
    const identity = z.object({ status: z.object({ userInfo: z.object({ username: z.string() }) }) });
    const account = roleId.parse(required(env, plan.workerAccount));
    const who = identity.parse(JSON.parse(await kubectl(["auth", "whoami", "-o", "json", "--request-timeout=10s"])));
    if (who.status.userInfo.username !== `system:serviceaccount:${agentNamespace()}:${account}`)
      throw new Error("Kubernetes identity does not match the approved worker account.");
    report("worker-identity", { verified: true });
    phase = "fixture configuration";
    const fixture = resolveFixturePlan(plan, playbook);
    if (skipLegacy) reportLegacySkips(report, unavailable);
    else {
      await check("legacy-readiness", () => checkLegacyReadiness(fixture, env, report));
    }
    await check("release-health", () => checkReleaseHealth(fixture, env, report));
    await check("target-roles", () => checkFixtureRoles(fixture, playbook.iam, env, report, ["target"]));
    if (!skipLegacy) await check("legacy-roles", () => checkFixtureRoles(fixture, playbook.iam, env, report, ["legacy"]));
    await check("receipt-table", async () => {
      const db = new Client({ ...databaseConnection(databaseUrl, env), ...databaseLimits({ statement_timeout: 5000 }, env) });
      await db.connect();
      try { await db.query("SELECT assets FROM public.tf4_run_asset_receipts LIMIT 0"); }
      finally { await db.end(); }
      report("receipt-table", { readable: true });
    });
    const hosts = await check("dns-egress", async () => {
      const egress = await verifyAgentEgressDns(required(env, "TF4_AGENT_EGRESS_DNS"));
      const hosts = Object.keys(egress?.addresses ?? {});
      report("dns-egress", { approvedHosts: hosts.length });
      return hosts;
    });
    await check("admission-capacity", async () => {
      const capacity = await inspectLaunchCapacity(kubectl);
      report("admission-capacity", capacity);
      if (capacity.held || capacity.queued || capacity.active >= capacity.projectCap || !capacity.agentAvailable)
        throw new Error("Cluster admission is not available for a new launch.");
    });
    const replay = await check("no-dispatch-replay", async () => {
      if (allowSalvageJob && !playbook.salvage.job) {
        report("twin:salvage-schema", { passed: false, reason: "The deployed playbook does not declare a Kubernetes salvage Job." });
        throw new Error("Missing playbook salvage Job.");
      }
      return replayPreparation(repo, path.resolve(required(env, "TF4_RUNS_DIR")), projectFile, playbookFile,
        project.oldApplicationUrl ?? (unavailable ? undefined : required(env, plan.legacyOrigin)), databaseUrl, report, allowSalvageJob, unavailable);
    });
    const image = await check("agentrun-server-dry-runs", async () => {
      const fallback = async () => {
        const assets = await readRunAssets(repo, playbookFile, "codex");
        const recorded = await loadTwinPlaybook(playbookFile, recordedPlaybook(repo, playbookFile, assets));
        report("agentrun-plan", { source: "assets-without-replay" });
        return { config: twinGenerationConfig(recorded, assets), assets };
      };
      return dryRunTurns(`preflight-${randomBytes(8).toString("hex")}`, replay ?? await fallback(), browser, report);
    });
    if (noModel || !hosts || !image) report("model-tool-schema", { skipped: true });
    else await check("model-tool-schema", async () => {
      report("model-tool-schema", await checkModelTools(env, image, models.primary, hosts, plan.stockRequiresCustom));
    });
    report("preflight", { passed: !failed && !diagnostic && allowSalvageJob,
      ...(!allowSalvageJob && { incomplete: true }), ...(diagnostic && { diagnostic: true }) });
    if (failed || (!allowSalvageJob && !diagnostic)) process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({ stage: phase, passed: false,
      ...(error instanceof ModelToolRejection && { status: error.status, toolsParameter: error.toolsParameter }) }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await main();
