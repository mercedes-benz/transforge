// Implements verify deployment producer.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomBytes } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { writeJson } from "../engine/fsutil.ts";
import { DeploymentStageError, flywayFailure } from "./deployment-failure.ts";
import { backendLayout, type BackendTarget } from "../playbook/target-stack.ts";
import { frozenBackend, gitOutput, MigrationContractError, migrationFiles } from "./migration-sources.ts";
import type { DeployVerifier } from "./legacy-deployment.ts";
import { collectLiveNfr } from "./live-nfr-probes.ts";
import { pinnedImage, replayDeadlineSeconds, runningVerifierImage, VerifyNamespace } from "./verify-kind.ts";
import { aksVerifier, candidateRepository, verifyRegistrySignature } from "./verify-registry.ts";
import { candidateConnected, freezePostgres, observePostgres, postgresEnv, postgresJob, postgresScript, preparePostgres, seedFromExport } from "./verify-postgres.ts";

const flywayJob = "verifier-flyway";
const candidateJob = "verification-candidate";
const applicationSecret = "candidate-db";
const postgresSecret = "verifier-db";
const probes = { readiness: "/actuator/health/readiness", liveness: "/actuator/health/liveness" };
const candidateSha = z.string().regex(/^[a-f0-9]{40}$/);
const runId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const nodePod = z.object({ status: z.object({
  podIP: z.ipv4(), containerStatuses: z.array(z.object({ imageID: z.string(), ready: z.boolean() })).length(1),
}) });
const settingsSchema = z.strictObject({ postgres: pinnedImage, flyway: pinnedImage });
type Settings = z.infer<typeof settingsSchema>;
const password = () => randomBytes(32).toString("hex");
const status = async (cluster: VerifyNamespace, pod: string) =>
  nodePod.parse(JSON.parse((await cluster.command(["get", "pod", pod, "-o", "json"])).toString())).status;
const secret = async (cluster: VerifyNamespace, name: string, value: string) => {
  await cluster.command(["create", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "Secret",
    metadata: { name }, stringData: { password: value }, type: "Opaque" }));
};
const secretRef = (name: string, key = "password") => ({ name, key });
const wait = "exec sleep 300";
const observeSchema = (cluster: VerifyNamespace, pod: string) => observePostgres(cluster, pod).catch(error => {
  throw error instanceof z.ZodError ? new DeploymentStageError("schema", error.issues.slice(0, 5).map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ")) : error;
});
async function candidateFailure(cluster: VerifyNamespace, stage: "candidate-startup" | "health", error: unknown): Promise<never> {
  const log = await cluster.command(["logs", "-l", `tf4.transforge.io/verify=${candidateJob}`, "--tail=40", "--all-containers"])
    .then(text => text.toString().trim(), () => "");
  throw log ? new DeploymentStageError(stage, `${stage === "health" ? "Health probes did not report UP" : "The candidate did not become ready"}. Last log lines: ${log}`) : error;
}

async function migrations(root: string, revision: string, dir: string) {
  const versions = (await migrationFiles(root, revision, dir).catch(error => {
    throw error instanceof MigrationContractError ? new DeploymentStageError("flyway", error.message) : error;
  })).map(file => file.version);
  return { versions, archive: await gitOutput(root, "archive", "--format=tar", revision, "--", dir) };
}

/** Returns the start command, environment, secrets and migration directory for the candidate container. */
export function candidateRuntime(backend: BackendTarget, dbIp: string): { script: string; env: Record<string, string>;
  secrets: Record<string, { name: string; key: string }>; migrations: string } {
  if (backend === "aspnet-core") return { script: "exec dotnet /app/Conversion.Backend.dll",
    env: { ASPNETCORE_URLS: "http://0.0.0.0:8080", ConnectionStrings__Default: `Host=${dbIp};Port=5432;Database=parity;Username=tf4_candidate` },
    secrets: { DATASOURCE_PASSWORD: secretRef(applicationSecret) }, migrations: backendLayout[backend].migrations };
  return { script: "exec java -jar /app/app.jar", env: {
    SERVER_PORT: "8080", SPRING_DATASOURCE_URL: `jdbc:postgresql://${dbIp}:5432/parity`, SPRING_DATASOURCE_USERNAME: "tf4_candidate",
    SPRING_FLYWAY_ENABLED: "false", SPRING_SQL_INIT_MODE: "never", MANAGEMENT_ENDPOINT_HEALTH_PROBES_ENABLED: "true",
  }, secrets: { SPRING_DATASOURCE_PASSWORD: secretRef(applicationSecret) }, migrations: backendLayout[backend].migrations };
}


/** Returns configured Verify Deployment. */
export function configuredVerifyDeployment(runsRoot: string, config?: Settings & { browser?: string }): DeployVerifier | undefined {
  const env = config ? { postgres: config.postgres, flyway: config.flyway } :
    { postgres: process.env.TF4_VERIFY_POSTGRES_IMAGE, flyway: process.env.TF4_VERIFY_FLYWAY_IMAGE };
  if (Object.values(env).every(value => value === undefined)) return;
  const settings = settingsSchema.parse(env);
  return async (candidate, plan) => {
    const root = path.join(runsRoot, runId.parse(candidate.runId));
    const browser = config?.browser ?? process.env.TF4_VERIFY_BROWSER_IMAGE;
    let nfr: Awaited<ReturnType<typeof collectLiveNfr>> | undefined;
    const deployment = await produceDeployment(candidate, path.join(root, "target"), settings, plan && browser ?
      async resource => { nfr = await collectLiveNfr(candidate, plan, browser, resource).catch(() => undefined); } : undefined,
    await frozenBackend(root));
    const results = { ...deployment, ...(nfr && { nfr }) };
    await writeJson(path.join(root, "receipts", "deployment", `${candidate.candidateSha}.json`), results);
    return results;
  };
}

/** Returns produce Deployment. */
export async function produceDeployment(candidate: Parameters<DeployVerifier>[0], targetDir: string, settings: Settings,
  onReady?: (resource: { cluster: VerifyNamespace; candidateJob: string; candidateIp: string; postgresPod: string }) => Promise<void>,
  backend: BackendTarget = "spring-boot") {
  const revision = candidateSha.parse(candidate.candidateSha);
  const target = aksVerifier();
  const image = pinnedImage.parse(`${candidateRepository(revision, target?.host)}@${candidate.imageDigest}`);
  const { postgres, flyway } = settingsSchema.parse(settings);
  if (target) await verifyRegistrySignature(target.host, image);
  const { versions, archive } = await migrations(targetDir, revision, backendLayout[backend].migrations);
  const cluster = VerifyNamespace.candidate(target);
  const deadlineSeconds = onReady ? replayDeadlineSeconds : undefined;
  try {
    await cluster.create();
    await Promise.all([cluster.allowJobConnection(flywayJob, postgresJob, 5432),
      cluster.allowJobConnection(candidateJob, postgresJob, 5432), cluster.allowJobConnection(flywayJob, candidateJob, 8080)]);
    const migrationPassword = password(), candidatePassword = password();
    await Promise.all([secret(cluster, postgresSecret, password()), secret(cluster, applicationSecret, candidatePassword)]);
    const pg = await cluster.job(postgresJob, postgres, postgresScript, postgresEnv, { tmp: true, postgresSocket: true, deadlineSeconds,
      secrets: { POSTGRES_PASSWORD: secretRef(postgresSecret) } });
    await preparePostgres(cluster, pg, migrationPassword, candidatePassword);
    const dbIp = (await status(cluster, pg)).podIP;
    const runner = await cluster.job(flywayJob, flyway, wait, {}, { tmp: true });
    await cluster.exec(runner, ["tar", "--extract", "--no-same-owner", "-C", "/work"], archive);
    const url = `jdbc:postgresql://${dbIp}:5432/parity`;
    await cluster.exec(runner, ["sh", "-ec", `
      IFS= read -r FLYWAY_PASSWORD
      export FLYWAY_PASSWORD
      /flyway/flyway -url="$1" -user=tf4_migration -locations="filesystem:$2" -cleanDisabled=true migrate >/work/flyway.log 2>&1
      /flyway/flyway -url="$1" -user=tf4_migration -locations="filesystem:$2" -cleanDisabled=true validate >>/work/flyway.log 2>&1
    `, "flyway", url, `/work/${backendLayout[backend].migrations}`], Buffer.from(migrationPassword + "\n")).catch(async error => {
      const log = await cluster.exec(runner, ["tail", "-n", "80", "/work/flyway.log"]).then(text => text.toString(), () => "");
      throw flywayFailure(log) ?? error;
    });
    await seedFromExport(cluster, pg, path.dirname(targetDir));
    await freezePostgres(cluster, pg);
    const seeded = await observeSchema(cluster, pg);
    if (!isDeepStrictEqual(seeded.history.map(row => row.version).sort(), [...versions].sort()))
      throw new Error("Flyway history did not cover all committed migrations.");
    const ready = async () => {
    const start = candidateRuntime(backend, dbIp);
    const pod = await cluster.job(candidateJob, image, start.script, start.env, { tmp: true, secrets: start.secrets,
      validateManifest: true, port: 8080, probes, deadlineSeconds });
    const observed = await status(cluster, pod);
    const runtime = observed.containerStatuses[0]!;
    if (!runtime.ready || !await runningVerifierImage(image, runtime.imageID, !target))
      throw new Error("Running candidate did not report its pinned image digest.");
    return { pod, observed };
    };
    const { observed } = await ready().catch(error => candidateFailure(cluster, "candidate-startup", error));
    await (async () => { for (const probe of ["/actuator/health", probes.readiness, probes.liveness]) {
      const value = await cluster.exec(runner, ["sh", "-ec",
        'if command -v curl >/dev/null 2>&1; then curl --fail --silent --max-time 5 "$1"; else python3 -c "import sys,urllib.request; sys.stdout.buffer.write(urllib.request.urlopen(sys.argv[1],timeout=5).read())" "$1"; fi',
        "probe", `http://${observed.podIP}:8080${probe}`], undefined, 64_000);
      z.object({ status: z.literal("UP") }).parse(JSON.parse(value.toString()));
    } })().catch(error => candidateFailure(cluster, "health", error));
    const finished = await observeSchema(cluster, pg);
    if (!await candidateConnected(cluster, pg, observed.podIP)) throw new Error("The candidate did not connect to the verifier datasource.");
    if (!isDeepStrictEqual(finished, seeded)) throw new Error("Candidate startup changed the seeded schema, rows, or migration history.");
    await onReady?.({ cluster, candidateJob, candidateIp: observed.podIP, postgresPod: pg });
    return {
      receipt: { ...candidate, gate: "deployment", observedImageDigest: candidate.imageDigest,
        tests: ["Crossplane candidate health, readiness and liveness", "PostgreSQL catalog, seed checksums and Flyway history"] },
      schemaValidated: true, dryRunAccepted: true, workload: candidateJob, secretRefs: [applicationSecret], image,
      probes: { readiness: true, liveness: true }, healthy: true, datasourceCount: 1,
      flyway: { present: true, applied: true, history: finished.history }, fixtureSchemaReferences: [],
      observedSchema: finished.observedSchema, candidateSeed: finished.candidateSeed,
    } satisfies Awaited<ReturnType<DeployVerifier>>;
  } finally {
    await cluster.close();
  }
}
