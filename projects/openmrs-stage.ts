// Implements openmrs stage.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile, spawn } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { git } from "../src/engine/fsutil.ts";
import { runTwinMaven } from "../src/engine/twin-maven.ts";
import type { TwinCandidate } from "../src/engine/twin-generation.ts";
import { selectKindIPv4Gateway } from "./openmrs-stagehand.mjs";

const exec = promisify(execFile);
const maven = "maven@sha256:c3c9d3ac4ce8431a3995c0318b8d390f448e693dd4fabc16e9b68d2e1f3d7b46";
const issuer = "http://127.0.0.1:18301/realms/tf4-clinical";
/** Defines legacy. */
export const legacy = "http://127.0.0.1:18300";
/** Defines browser Origin. */
export const browserOrigin = "http://127.0.0.1:18302";

async function docker(args: string[], environment: Record<string, string> = {}) {
  try {
    return (await exec("docker", args, {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...environment },
      timeout: 600_000, maxBuffer: 2_000_000,
    })).stdout.trim();
  } catch { throw new Error(`Candidate staging failed during docker ${args[0]}.`); }
}

async function alive(url: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await fetch(url, { redirect: "error", signal: AbortSignal.timeout(1500) }).then(r => r.ok).catch(() => false)) return;
    await setTimeout(1000);
  }
  throw new Error("Candidate health check timed out.");
}

async function freePort(host: string) {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject).listen(0, host, () => {
      const address = server.address();
      server.close();
      if (address && typeof address === "object") resolve(address.port);
      else reject(new Error("Could not allocate a candidate port."));
    });
  });
}

/** Describes stage. */
export type Stage = { target: URL; targetPort: number; admin: string; postgres: string };
/** With Clinical Stage. */
export async function withClinicalStage<T>(candidate: TwinCandidate, validate: (stage: Stage) => Promise<T>) {
  if (!candidate.runtimeContract) throw new Error("OpenMRS requires a declared runtime contract.");
  const { environment: names, tables } = candidate.runtimeContract;
  const checkout = path.join(candidate.runDir, "compile-checkout");
  if (git(checkout, ["rev-parse", "HEAD"]) !== candidate.commit ||
      git(checkout, ["status", "--porcelain", "--untracked-files=no"]))
    throw new Error("The compiled checkout does not match the candidate commit.");
  const user = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
  await access(path.join(checkout, "web", "dist", "index.html"));
  const packaged = await runTwinMaven(checkout, "backend", ["-Pproduction", "-DskipTests", "package"]);
  if (!packaged.passed) throw new Error(`Candidate Maven package failed: ${packaged.failure}.`);
  const build = path.join(checkout, "backend", "target");
  const jars = (await readdir(build)).filter(name => /^[a-zA-Z0-9._-]+\.jar$/.test(name));
  if (jars.length !== 1 || !jars[0]) throw new Error("Expected a single production JAR from the checked candidate.");

  const nonce = randomBytes(8).toString("hex");
  const db = `tf4-db-${nonce}`, application = `tf4-candidate-${nonce}`;
  const password = randomBytes(24).toString("hex");
  const bridge = selectKindIPv4Gateway(await docker(["network", "inspect", "kind", "--format", '{{range .IPAM.Config}}{{println .Gateway}}{{end}}']));
  const targetPort = await freePort(bridge);
  const target = new URL(`http://${bridge}:${targetPort}`);
  const source = path.resolve(candidate.sourceRoot, "../../../../web/src/main/java/org/openmrs/web/filter/initialization/InitializationWizardModel.java");
  const passwordDefault = process.env.OPENMRS_LEGACY_ADMIN_AUTH ? undefined :
    (await readFile(source, "utf8")).match(/ADMIN_DEFAULT_PASSWORD\s*=\s*"([^"\\]+)"/)?.[1];
  const admin = process.env.OPENMRS_LEGACY_ADMIN_AUTH ??
    (passwordDefault ? `Basic ${Buffer.from(`admin:${passwordDefault}`).toString("base64")}` : "");
  if (!admin) throw new Error("Synthetic legacy bootstrap authorization is unavailable.");
  const session = await fetch(`${legacy}/openmrs/ws/rest/v1/session`, {
    headers: { authorization: admin }, redirect: "error", signal: AbortSignal.timeout(5000),
  });
  if (!session.ok || !z.object({ authenticated: z.literal(true) }).safeParse(await session.json()).success)
    throw new Error("Synthetic legacy bootstrap authorization failed.");

  try {
    await docker(["run", "--detach", "--pull=never", "--name", db, "--publish", "127.0.0.1::5432",
      "--env", "POSTGRES_PASSWORD", "postgres:16.4"], { POSTGRES_PASSWORD: password });
    const pgPort = z.coerce.number().int().min(1).max(65535).parse((await docker(["port", db, "5432/tcp"])).split(":").at(-1));
    for (let attempt = 0; ; attempt++) {
      try { await docker(["exec", db, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]); break; }
      catch (error) { if (attempt === 29) throw error; await setTimeout(1000); }
    }
    const runtimePassword = randomBytes(24).toString("hex");
    const values = {
      address: bridge, port: String(targetPort), publicOrigin: browserOrigin,
      issuer, audience: "clinical-api", clientId: "clinical-web",
      viewerRole: "viewer", clinicianRole: "clinician",
      databaseUrl: `jdbc:postgresql://127.0.0.1:${pgPort}/postgres`,
      migrationUser: "postgres", migrationPassword: password,
      databaseUser: "clinical_runtime", databasePassword: runtimePassword,
    };
    const environment = Object.fromEntries(Object.entries(values).map(([key, value]) => {
      const name = names[key];
      if (!name) throw new Error(`Missing stage environment contract key: ${key}.`);
      return [name, value];
    }));
    await provisionRuntime(db, runtimePassword);
    await docker(["run", "--detach", "--pull=never", "--name", application, "--network", "host",
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user", user, "--read-only", "--tmpfs", "/tmp",
      "--mount", `type=bind,src=${path.join(build, jars[0])},dst=/candidate.jar,readonly`,
      ...Object.keys(environment).flatMap(key => ["--env", key]), "--entrypoint", "java", maven, "-jar", "/candidate.jar"], environment);
    await alive(new URL("/actuator/health", target).href);
    const table = (key: string) => {
      const name = tables[key];
      if (!name || !/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new Error(`Invalid stage table contract key: ${key}.`);
      return `"${name}"`;
    };
    await docker(["exec", db, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `
BEGIN;
INSERT INTO ${table("location")} (uuid, name) VALUES ('8d6c993e-c2cc-11de-8d13-0010c6dffd0f', 'Unknown Location');
INSERT INTO ${table("identifierType")} (uuid, name, system_uri, location_required)
VALUES ('05a29f94-c0ed-11e2-94be-8c13b969e334', 'OpenMRS ID', 'urn:tf4:openmrs-id', true);
INSERT INTO ${table("encounterType")} (uuid, name) VALUES ('67a71486-1a54-468f-ac3e-7091a9a79584', 'Vitals');
INSERT INTO ${table("vitalConcept")} (uuid, name, unit) VALUES ('00000000-0000-4000-8000-000000005089', 'Weight (kg)', 'kg');
COMMIT;
`]);
    return await validate({ target, targetPort, admin, postgres: db });
  } finally {
    await docker(["rm", "-f", application, db]).catch(() => undefined);
  }
}

async function provisionRuntime(container: string, password: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1"],
      { stdio: ["pipe", "ignore", "ignore"] });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error("Could not provision the disposable database role.")));
    child.stdin.on("error", reject);
    child.stdin.end(`\\set runtime_password '${z.string().regex(/^[0-9a-f]{48}$/).parse(password)}'
CREATE ROLE clinical_runtime LOGIN PASSWORD :'runtime_password';
GRANT USAGE ON SCHEMA public TO clinical_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO clinical_runtime;
`);
  });
}
