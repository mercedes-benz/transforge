// Implements nfr twins.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import type { LockedNfrRules } from "./nfr-contract.ts";
import { provisionGeneratedSeed, type TorqueContract } from "./nfr-seed.ts";
import { aksNfrCluster, provisionAksSeed } from "./nfr-twins-aks.ts";

const exec = promisify(execFile);
async function verifyPdfEndpoint(endpoint: string) {
  const body = JSON.stringify({ form: "Fixture.xml", mode: "REPORT", output: "PDF", userId: "fixture", records: [{ sequence: 1 }] });
  const digest = createHash("sha256").update(body).digest("hex");
  const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" },
    body, redirect: "error", signal: AbortSignal.timeout(5_000) });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!response.ok || response.headers.get("content-type") !== "application/pdf" ||
      response.headers.get("x-tf4-request-sha256") !== digest || bytes.subarray(0, 5).toString() !== "%PDF-" ||
      !bytes.includes(Buffer.from(digest)))
    throw new Error("Headless PDF fixture did not bind the response to the exact request.");
}
const composeFile = fileURLToPath(new URL("../../infra/nfr-twins.compose.yaml", import.meta.url));
const composeModules = {
  "headless-pdf": { image: "TF4_NFR_PDF_IMAGE", port: 8080, health: "/healthz" },
  "minio-s3": { image: "TF4_NFR_S3_IMAGE", port: 9000, health: "/healthz" },
  "mailpit-smtp": { image: "TF4_NFR_MAILPIT_IMAGE", port: 8025, health: "/readyz" },
  "sftp-axway-mock": { image: "TF4_NFR_SFTP_IMAGE", port: 22 },
  "generated-seed-db": { image: "TF4_NFR_SEED_IMAGE", port: 5432 },
} as const;
type ComposeModule = keyof typeof composeModules;
const isComposeModule = (value: string): value is ComposeModule => Object.hasOwn(composeModules, value);
const digestImage = /^(?:[a-z0-9][a-z0-9.:-]*\/)?(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*@sha256:[0-9a-f]{64}$/;
const localImage = /^sha256:[0-9a-f]{64}$/;
const compose = (project: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
  exec("docker", ["compose", "--env-file", "/dev/null", "--file", composeFile, "--project-name", project, ...args],
    { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, timeout: 180_000, maxBuffer: 300_000 }).then(result => result.stdout.trim());
const projectName = (runId: string) => `tf4-nfr-${createHash("sha256").update(runId).digest("hex").slice(0, 24)}`;
const composeSelection = (rules: LockedNfrRules) => [...new Set(rules.flatMap(rule => rule.mode === "twin-mock" ?
  [rule.spec] : rule.assumedTwinModule ? [rule.assumedTwinModule] : []))].sort();

async function sshReady(port: number) {
  return new Promise<boolean>(resolve => {
    const socket = createConnection({ host: "127.0.0.1", port, timeout: 2000 });
    const finish = (ready: boolean) => { socket.destroy(); resolve(ready); };
    socket.once("data", chunk => finish(chunk.toString("ascii").startsWith("SSH-2.0-")));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.once("end", () => finish(false));
  });
}

async function keycloakReady(env: NodeJS.ProcessEnv) {
  const realm = env.TF4_NFR_KEYCLOAK_REALM;
  if (!realm || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(realm))
    throw new Error("A preconfigured Keycloak fixture realm is required.");
  const issuer = `http://127.0.0.1:18301/realms/${realm}`;
  const response = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000), redirect: "error" });
  const document = z.object({ issuer: z.string() }).safeParse(response.ok ? await response.json() : undefined);
  if (!document.success || document.data.issuer !== issuer) throw new Error("The existing Keycloak fixture issuer is unavailable.");
  return issuer;
}

/** Plan Nfr Twins. */
export function planNfrTwins(rules: LockedNfrRules, env: NodeJS.ProcessEnv) {
  const selection = composeSelection(rules);
  const modules = selection.filter(isComposeModule);
  if (selection.some(name => !isComposeModule(name) && name !== "twin-iam-keycloak" && name !== "virtual-clock"))
    throw new Error("No approved provisioning adapter for a selected twin.");
  const images: NodeJS.ProcessEnv = {};
  for (const module of modules) {
    const key = composeModules[module].image;
    const value = env[key];
    if (!value || !(digestImage.test(value) || localImage.test(value)))
      throw new Error(`A digest-pinned image must be configured for ${module}.`);
    images[key] = value;
  }
  return { modules, images, keycloak: selection.includes("twin-iam-keycloak"), clock: selection.includes("virtual-clock") };
}

const inspectImage = (id: string) => exec("docker", ["image", "inspect", "--format", "{{.Id}}", id],
  { timeout: 5_000, maxBuffer: 4096 }).then(({ stdout }) => stdout.trim(), () => undefined);

/** Verify Local Twin Images. */
export async function verifyLocalTwinImages(images: NodeJS.ProcessEnv, inspect = inspectImage) {
  const ids = [...new Set(Object.values(images).filter((id): id is string => Boolean(id && localImage.test(id))))];
  await Promise.all(ids.map(async id => {
    if (await inspect(id) !== id) throw new Error("The selected local twin image ID is not present in the Docker image store.");
  }));
}

/** Returns provision Nfr Twins. */
export async function provisionNfrTwins(runId: string, rules: LockedNfrRules, env = process.env,
  fixtures?: { runDir: string; torque?: TorqueContract }) {
  const aks = aksNfrCluster(runId, env);
  if (aks && composeSelection(rules).some(module => isComposeModule(module) && module !== "generated-seed-db"))
    throw new Error("A selected NFR twin has no AKS provisioning adapter.");
  const selected = planNfrTwins(rules, env);
  if (!aks) await verifyLocalTwinImages(selected.images);
  const project = projectName(runId);
  const endpoints: { module: string; address: string }[] = [];
  if (selected.keycloak) endpoints.push({ module: "twin-iam-keycloak", address: await keycloakReady(env) });
  if (selected.clock) {
    if (!fixtures) throw new Error("Virtual clock needs a run fixture directory.");
    const file = "nfr_virtual_clock.json";
    await writeFile(path.join(fixtures.runDir, file), JSON.stringify({
      mode: "assumed", timezone: "Asia/Tokyo", now: "2000-01-04T02:00:00+09:00", cron: "0 2 * * *",
    }));
    endpoints.push({ module: "virtual-clock", address: file });
  }
  if (!selected.modules.length) return endpoints;
  if (aks) return [...endpoints, await provisionAksSeed(aks, selected.images.TF4_NFR_SEED_IMAGE, fixtures?.torque)];
  const credentials = { TF4_NFR_SFTP_USERS: `tf4-fixture:${randomBytes(24).toString("hex")}:::upload`,
    TF4_NFR_SEED_PASSWORD: randomBytes(24).toString("hex") };
  try {
    const configuration = { ...selected.images, ...credentials };
    await compose(project, ["up", "--detach", "--pull", "never", "--wait", "--wait-timeout", "45", ...selected.modules], configuration);
    for (const module of selected.modules) {
      const settings = composeModules[module];
      const getPort = async (internal: number) => {
        const output = await compose(project, ["port", module, String(internal)], configuration);
        const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(output)?.[1]);
        if (!port || port > 65535) throw new Error("Twin is not mapped to a loopback port.");
        return port;
      };
      const port = await getPort(settings.port);
      const http = `http://127.0.0.1:${port}`;
      let ready: boolean = module === "generated-seed-db";
      for (let attempt = 0; attempt < 10 && !ready; attempt++) {
        ready = "health" in settings
          ? await fetch(http + settings.health, { signal: AbortSignal.timeout(2000), redirect: "error" }).then(r => r.ok, () => false)
          : await sshReady(port);
        if (!ready) await setTimeout(500);
      }
      if (!ready) throw new Error("Twin health probe failed.");
      if (module === "generated-seed-db") {
        if (!fixtures?.torque) throw new Error("Generated seed requires a Torque contract.");
        await provisionGeneratedSeed(port, credentials.TF4_NFR_SEED_PASSWORD, fixtures.torque);
        endpoints.push({ module, address: `postgresql://127.0.0.1:${port}/tf4_fixture` });
        continue;
      }
      if (module === "sftp-axway-mock" && fixtures) {
        const fixture = path.join(fixtures.runDir, "nfr-jarc-shift-jis.txt");
        await writeFile(fixture, Buffer.from("93fa967b8cea0d0a", "hex"));
        await compose(project, ["cp", fixture, "sftp-axway-mock:/home/tf4-fixture/upload/nfr-jarc-shift-jis.txt"], configuration);
      }
      const address = module === "sftp-axway-mock" ? `sftp://127.0.0.1:${port}`
        : module === "mailpit-smtp" ? `smtp://127.0.0.1:${await getPort(1025)}`
        : module === "headless-pdf" ? http + "/v1/render" : http;
      if (module === "headless-pdf") await verifyPdfEndpoint(address);
      endpoints.push({ module, address });
    }
    return endpoints;
  } catch {
    await stopNfrTwins(runId, rules).catch(() => undefined);
    throw new Error("A selected NFR twin could not be provisioned or verified.");
  }
}

/** Stop Nfr Twins. */
export async function stopNfrTwins(runId: string, rules: LockedNfrRules, env = process.env) {
  if (!composeSelection(rules).some(isComposeModule)) return;
  const aks = aksNfrCluster(runId, env);
  if (aks) {
    if (composeSelection(rules).includes("generated-seed-db"))
      await aks.close().catch(() => { throw new Error("AKS NFR twin namespace cleanup did not complete."); });
    return;
  }
  try { await compose(projectName(runId), ["down", "--volumes"]); }
  catch { throw new Error("NFR twin cleanup did not complete."); }
}
