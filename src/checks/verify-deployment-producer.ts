// Implements verify deployment producer.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { writeJson } from "../engine/fsutil.ts";
import type { DeployVerifier } from "./legacy-deployment.ts";
import { collectLiveNfr } from "./live-nfr-probes.ts";
import { pinnedImage, replayDeadlineSeconds, runningVerifierImage, VerifyNamespace } from "./verify-kind.ts";
import { aksVerifier, candidateRepository } from "./verify-registry.ts";
import { candidateConnected, freezePostgres, observePostgres, postgresEnv, postgresJob, postgresScript, preparePostgres } from "./verify-postgres.ts";

const run = promisify(execFile);
const flywayJob = "verifier-flyway";
const candidateJob = "verification-candidate";
const applicationSecret = "candidate-db";
const postgresSecret = "verifier-db";
const probes = { readiness: "/actuator/health/readiness", liveness: "/actuator/health/liveness" };
const migrateDir = "backend/src/main/resources/db/migration";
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

async function migrations(root: string, revision: string) {
  const git = async (...args: string[]) => (await run("git", args, { cwd: root, encoding: "buffer",
    maxBuffer: 16_000_000, timeout: 15_000 })).stdout;
  const files = (await git("ls-tree", "-rz", revision, "--", migrateDir)).toString().split("\0").filter(Boolean);
  const pattern = new RegExp(`^100(?:644|755) blob [a-f0-9]{40}\\t${migrateDir}/V([0-9]+(?:[_.][0-9]+)*)__[-\\w]+\\.sql$`);
  const versions = files.map(file => pattern.exec(file)?.[1]?.replaceAll("_", "."));
  if (!versions.length || versions.length > 1000 || versions.some(version => !version) || new Set(versions).size !== versions.length)
    throw new Error("Expected unique, committed versioned SQL migrations at the Flyway migration path.");
  return { versions, archive: await git("archive", "--format=tar", revision, "--", migrateDir) };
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
      async resource => { nfr = await collectLiveNfr(candidate, plan, browser, resource).catch(() => undefined); } : undefined);
    const results = { ...deployment, ...(nfr && { nfr }) };
    await writeJson(path.join(root, "receipts", "deployment", `${candidate.candidateSha}.json`), results);
    return results;
  };
}

/** Returns produce Deployment. */
export async function produceDeployment(candidate: Parameters<DeployVerifier>[0], targetDir: string, settings: Settings,
  onReady?: (resource: { cluster: VerifyNamespace; candidateJob: string; candidateIp: string; postgresPod: string }) => Promise<void>) {
  const revision = candidateSha.parse(candidate.candidateSha);
  const target = aksVerifier();
  const image = pinnedImage.parse(`${candidateRepository(revision, target?.host)}@${candidate.imageDigest}`);
  const { postgres, flyway } = settingsSchema.parse(settings);
  const { versions, archive } = await migrations(targetDir, revision);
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
    `, "flyway", url, `/work/${migrateDir}`], Buffer.from(migrationPassword + "\n"));
    await freezePostgres(cluster, pg);
    const seeded = await observePostgres(cluster, pg);
    if (!isDeepStrictEqual(seeded.history.map(row => row.version).sort(), [...versions].sort()))
      throw new Error("Flyway history did not cover all committed migrations.");
    const pod = await cluster.job(candidateJob, image, "exec java -jar /app/app.jar", {
      SERVER_PORT: "8080", SPRING_DATASOURCE_URL: url, SPRING_DATASOURCE_USERNAME: "tf4_candidate",
      SPRING_FLYWAY_ENABLED: "false", MANAGEMENT_ENDPOINT_HEALTH_PROBES_ENABLED: "true",
    }, { tmp: true, secrets: { SPRING_DATASOURCE_PASSWORD: secretRef(applicationSecret) },
      validateManifest: true, port: 8080, probes, deadlineSeconds });
    const observed = await status(cluster, pod);
    const runtime = observed.containerStatuses[0]!;
    if (!runtime.ready || !await runningVerifierImage(image, runtime.imageID, !target))
      throw new Error("Running candidate did not report its pinned image digest.");
    for (const probe of ["/actuator/health", probes.readiness, probes.liveness]) {
      const value = await cluster.exec(runner, ["curl", "--fail", "--silent", "--max-time", "5",
        `http://${observed.podIP}:8080${probe}`], undefined, 64_000);
      z.object({ status: z.literal("UP") }).parse(JSON.parse(value.toString()));
    }
    const finished = await observePostgres(cluster, pg);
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
