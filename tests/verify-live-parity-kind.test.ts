// Tests verify live parity kind.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import { produceSignedParity } from "../src/checks/legacy-live-observations.ts";
import { verifyRuntimeParity } from "../src/checks/signed-runtime-evidence.ts";
import { runningVerifierImage, verifierSigningJob, verifierSigningMount, verifierSigningSecret, VerifyNamespace } from "../src/checks/verify-kind.ts";
import { freezePostgres, postgresEnv, postgresJob, postgresScript, preparePostgres } from "../src/checks/verify-postgres.ts";
import { createRuntimeSigner } from "../src/checks/verify-runtime-signing.ts";

const site = `exec node --input-type=module -e '
import { createServer } from "node:http";
createServer((req,res) => {
  if (req.url === "/session") { res.setHeader("set-cookie", "fixture-session=active; HttpOnly; SameSite=Strict"); res.end("signed in"); return; }
  if (req.url === "/invoice") {
    if (process.env.BASELINE && req.headers.cookie !== "fixture-session=active") { res.statusCode = 401; res.end("auth required"); return; }
    res.end("<!doctype html><html><body><main>Invoice 7 released.</main></body></html>");
    return;
  }
  if (req.url === "/api/invoice") {
    res.statusCode = 403; res.setHeader("content-type","application/json"); res.end(JSON.stringify({code:"INVOICE_RESTRICTED"})); return;
  }
  res.end("ready");
}).listen(8080,"0.0.0.0");'
`;
const name = "live-browser";
const capture = `
import { captureScreen, openedBrowser } from "/opt/agent/interactive-parity.mjs";
const [legacy,target] = process.argv.slice(1).map(value => new URL("http://"+value+":8080"));
const browser = await openedBrowser(true);
try {
  const allowed = origin => url => url.origin === origin.origin;
  const frame = origin => ({address:new URL("/invoice",origin).href,inputs:[],read:"main"});
  await browser.page.goto(new URL("/session",legacy).href);
  const baseline = await captureScreen(browser.page,frame(legacy),allowed(legacy));
  const repeated = await captureScreen(browser.page,frame(legacy),allowed(legacy));
  if (baseline.receipt !== repeated.receipt) throw new Error("Legacy session evidence changed.");
  const current = await captureScreen(browser.page,frame(target),allowed(target));
  console.log(JSON.stringify({baseline,current}));
} finally { await browser.close(); }
`;
const podStatus = z.object({ status: z.object({ podIP: z.ipv4(),
  containerStatuses: z.array(z.object({ imageID: z.string() })).length(1) }) });

test("Crossplane signs live Stagehand session, API error and Flyway-seeded Postgres mutation observations",
  { skip: process.env.TF4_VERIFY_LIVE !== "1", timeout: 360_000 }, async () => {
    const cluster = new VerifyNamespace();
    const builder = process.env.TF4_VERIFY_BUILDER_IMAGE ?? "";
    const browserImage = process.env.TF4_VERIFY_BROWSER_IMAGE ?? "";
    const postgres = process.env.TF4_VERIFY_POSTGRES_IMAGE ?? "";
    const flyway = process.env.TF4_VERIFY_FLYWAY_IMAGE ?? "";
    const status = async (pod: string) =>
      podStatus.parse(JSON.parse((await cluster.command(["get", "pod", pod, "-o", "json"])).toString())).status;
    try {
      await cluster.create();
      await assert.rejects(cluster.job("not-a-signer", builder, "true", {},
        { secrets: { SIGNING_KEY: { name: verifierSigningSecret, key: "api-parity" } } }), /reserved/);
      await Promise.all([
        cluster.allowJobConnection(name, "live-legacy", 8080),
        cluster.allowJobConnection(name, "live-target", 8080),
        cluster.allowJobConnection("live-flyway", postgresJob, 5432),
      ]);
      await cluster.command(["create", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "Secret",
        metadata: { name: "fixture-postgres" }, stringData: { password: randomBytes(32).toString("hex") } }));
      const [legacy, target, browser, db, migration] = await Promise.all([
        cluster.job("live-legacy", builder, site, { BASELINE: "1" }),
        cluster.job("live-target", builder, site),
        cluster.job(name, browserImage, "exec sleep 280", {}, { tmp: true }),
        cluster.job(postgresJob, postgres, postgresScript, postgresEnv, { tmp: true, postgresSocket: true,
          secrets: { POSTGRES_PASSWORD: { name: "fixture-postgres", key: "password" } } }),
        cluster.job("live-flyway", flyway, "exec sleep 280", {}, { tmp: true }),
      ]);
      const migrationPassword = randomBytes(32).toString("hex");
      await preparePostgres(cluster, db, migrationPassword, randomBytes(32).toString("hex"));
      const [legacyPod, targetPod, dbPod] = await Promise.all([status(legacy), status(target), status(db)]);
      assert.equal(await runningVerifierImage(builder, targetPod.containerStatuses[0]!.imageID), true);
      await cluster.exec(migration, ["sh", "-ec", "mkdir -p /work/sql; cat >/work/sql/V1__invoice.sql"], Buffer.from(
        "CREATE TABLE legacy_invoice(id int PRIMARY KEY, released boolean NOT NULL); CREATE TABLE target_invoice(LIKE legacy_invoice INCLUDING ALL);" +
        "INSERT INTO legacy_invoice VALUES (7,false); INSERT INTO target_invoice VALUES (7,false);"));
      await cluster.exec(migration, ["sh", "-ec", `IFS= read -r FLYWAY_PASSWORD; export FLYWAY_PASSWORD
        /flyway/flyway -url="$1" -user=tf4_migration -locations=filesystem:/work/sql migrate >/work/migration.log 2>&1`,
      "migrate", `jdbc:postgresql://${dbPod.podIP}:5432/parity`], Buffer.from(migrationPassword + "\n"));
      await freezePostgres(cluster, db);
      const frames = JSON.parse((await cluster.exec(browser, ["node", "--input-type=module", "-e", capture,
        legacyPod.podIP, targetPod.podIP], undefined, 16_000_000)).toString()) as { baseline: unknown; current: unknown };
      const api = async (ip: string) => JSON.parse((await cluster.exec(browser, ["node", "--input-type=module", "-e", `
        const result = await fetch("http://"+process.argv[1]+":8080/api/invoice",{redirect:"error",signal:AbortSignal.timeout(5000)});
        console.log(JSON.stringify({status:result.status,value:await result.json()}));
      `, ip])).toString()) as { status: number; value: unknown };
      const dbQuery = async (sql: string) => (await cluster.exec(db, ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
        "-U", "tf4_candidate", "-d", "parity"], Buffer.from(sql))).toString().trim();
      const row = z.array(z.object({ id: z.number().int(), released: z.boolean() }));
      const { keys, signEvidence } = await createRuntimeSigner(cluster, builder);
      const pods = z.object({ items: z.array(z.object({
        metadata: z.object({ labels: z.record(z.string(), z.string()) }),
        spec: z.object({ volumes: z.array(z.object({ secret: z.object({ secretName: z.string() }).optional() })),
          containers: z.array(z.object({ volumeMounts: z.array(z.object({ mountPath: z.string(), readOnly: z.boolean().optional() })) })) }),
      })) }).parse(JSON.parse((await cluster.command(["get", "pods", "-o", "json"])).toString())).items;
      assert.deepEqual(pods.filter(pod => pod.spec.volumes.some(vol => vol.secret?.secretName === verifierSigningSecret))
        .map(pod => pod.metadata.labels["tf4.transforge.io/verify"]), [verifierSigningJob]);
      assert.deepEqual(pods.flatMap(pod => pod.spec.containers.flatMap(container => container.volumeMounts))
        .filter(mount => mount.mountPath === verifierSigningMount), [{ mountPath: verifierSigningMount, readOnly: true }]);
      const imageDigest = builder.slice(builder.lastIndexOf("@") + 1);
      const binding = { runId: "verify-live-fixture", candidateSha: "a".repeat(40), imageDigest };
      const receipts = await produceSignedParity(binding, {
        screen: [{ id: "invoice-screen", name: "Invoice page reuses the authenticated legacy session",
          screen: { kind: "screen", legacyPath: "/invoice", candidatePath: "/invoice", read: "main", inputs: [] } }],
        api: [{ id: "invoice-read", name: "Protected invoice exposes matching API error", expectedStatus: 403,
          legacy: () => api(legacyPod.podIP), target: () => api(targetPod.podIP) }],
        db: [{ id: "invoice-release", name: "Release results in matching persisted state", keys: ["id"],
          snapshot: async side => row.parse(JSON.parse(await dbQuery(side === "legacy" ?
            "SELECT json_agg(t) FROM legacy_invoice t;" : "SELECT json_agg(t) FROM target_invoice t;"))),
          mutate: async () => {
            await dbQuery("BEGIN; UPDATE legacy_invoice SET released=true WHERE id=7; UPDATE target_invoice SET released=true WHERE id=7; COMMIT;");
          } }],
      }, { observedImageDigest: imageDigest, minSsim: 0.99, canMutate: action => action === "invoice-release",
        legacyCapture: async () => frames.baseline, targetCapture: async () => frames.current,
        signEvidence });
      assert.equal((await verifyRuntimeParity(binding, async () => receipts, keys)).passed, true);
      assert.equal((await verifyRuntimeParity({ ...binding, runId: "other" }, async () => receipts, keys)).passed, false);
    } finally {
      await cluster.close();
    }
  });
