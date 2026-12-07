// Tests verify runtime replay kind.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { z } from "zod";
import { verifyKubectl, VerifyNamespace } from "../src/checks/verify-kind.ts";
import { withCorporateSnapshots } from "../src/checks/verify-mutation-snapshot.ts";
import { postgresEnv, postgresJob, postgresScript } from "../src/checks/verify-postgres.ts";
import { collectRuntimeReplay } from "../src/checks/verify-runtime-replay.ts";
import { mutationPermission } from "../src/engine/legacy-mutation.ts";
import { mutationDefinition, mutationDefinitionSha } from "../src/engine/legacy-mutation-definition.ts";
import { readReplayApproval, replayDigest, saveReplayApproval } from "../src/engine/legacy-replay-review.ts";

const app = `
import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import pg from "/work/node_modules/pg/lib/index.js";
const side = process.argv[2];
const site = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (side === "legacy" && url.pathname === "/home.do") {
    res.setHeader("set-cookie", "fixture=active; HttpOnly; SameSite=Strict");
    res.setHeader("content-type", "text/html"); res.end('<main id="ready"><a href="/entry.do">Entry</a></main>'); return;
  }
  if (side === "legacy" && req.headers.cookie !== "fixture=active") { res.writeHead(401).end(); return; }
  if (url.pathname === "/entry.do") {
    res.setHeader("content-type", "text/html");
    res.end('<main id="data">Invoice 7</main><span id="message">Saved view</span>' + (side === "legacy" ?
      '<script>fetch("/secondary.do?private=fixture").catch(()=>{})</script>' : '<script>fetch("/api/invoice")</script>'));
    return;
  }
  if (url.pathname === "/secondary.do") { writeFileSync("/work/secondary-dispatched", "yes"); res.end(); return; }
  if (url.pathname === "/api/invoice") { res.end("{}"); return; }
  if (url.pathname === "/save.do" && req.method === "POST") {
    let body = ""; for await (const chunk of req) body += chunk;
    if (body !== "id=7") { res.writeHead(400).end(); return; }
    const config = JSON.parse(readFileSync("/work/db.json", "utf8"));
    const db = new pg.Client({ ...config, password: process.env.APP_PASSWORD, ssl: { ca: readFileSync("/work/db.crt") } });
    try {
      await db.connect();
      await db.query(side === "legacy" ? "UPDATE legacy_item SET saved = true WHERE id = $1" :
        "UPDATE target_item SET saved = true WHERE id = $1", [7]);
      res.writeHead(204).end();
    } catch { res.writeHead(500).end(); } finally { await db.end(); }
    return;
  }
  res.writeHead(404).end();
});
site.listen(8080, side === "legacy" ? "127.0.0.1" : "0.0.0.0");
await once(site, "listening");
if (side === "legacy") {
  const { legacySession } = await import("/opt/agent/legacy-session.mjs");
  process.exitCode = 0;
  await legacySession({ baseline: "http://127.0.0.1:8080/home.do?mode=reviewed", marker: "EXPIRED", readySelector: "#ready",
    keepaliveMinutes: 5 }, { headless: true, output: "/work" });
  site.close();
}
`;
const controller = `
import { readFileSync } from "node:fs";
const response = await fetch("http://127.0.0.1:3771/" + process.argv[1], {
  method: "POST", headers: { "x-tf4-controller": "1" }, body: readFileSync(0), signal: AbortSignal.timeout(35000),
});
console.log(JSON.stringify({ status: response.status, evidence: await response.json().catch(() => null) }));
`;
const podIp = async (scope: VerifyNamespace, pod: string) => z.ipv4().parse((await scope.command(
  ["get", "pod", pod, "-o", "jsonpath={.status.podIP}"])).toString());

test("Crossplane verifies locked screen, rendered API flow and an approved mutation through replay-capture",
  { skip: process.env.TF4_VERIFY_REPLAY_LIVE !== "1", timeout: 360_000 }, async () => {
    const cluster = new VerifyNamespace();
    const namespace = `tf4-snapshot-fixture-${randomBytes(6).toString("hex")}`;
    const snapshot = new VerifyNamespace(undefined, namespace);
    const browser = process.env.TF4_VERIFY_BROWSER_IMAGE ?? "";
    const postgres = process.env.TF4_VERIFY_POSTGRES_IMAGE ?? "";
    const password = randomBytes(32).toString("hex");
    const secret = (scope: VerifyNamespace, name: string, stringData: Record<string, string>) =>
      scope.command(["create", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "Secret", metadata: { name }, stringData }));
    const runDir = path.resolve("runs", `replay-fixture-${randomBytes(6).toString("hex")}`);
    try {
      await Promise.all([cluster.create(), snapshot.create(), mkdir(runDir, { recursive: true })]);
      await Promise.all([
        cluster.allowJobConnection("legacy-app", postgresJob, 5432),
        cluster.allowJobConnection("target-app", postgresJob, 5432),
        secret(cluster, "fixture-db", { password }),
        cluster.command(["create", "-f", "-"], JSON.stringify({
          apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name: "allow-fixture-snapshot" },
          spec: { podSelector: { matchLabels: { "tf4.transforge.io/verify": postgresJob } }, policyTypes: ["Ingress"],
            ingress: [{ from: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": namespace } } }],
              ports: [{ protocol: "TCP", port: 5432 }] }] },
        })),
      ]);
      const [db, legacy, target] = await Promise.all([
        cluster.job(postgresJob, postgres, `while ! test -f /work/server.crt; do sleep 1; done
          ${postgresScript} -c ssl=on -c ssl_cert_file=/work/server.crt -c ssl_key_file=/work/server.key`, postgresEnv,
        { postgresSocket: true, secrets: { POSTGRES_PASSWORD: { name: "fixture-db", key: "password" } } }),
        ...["legacy", "target"].map(side => cluster.job(`${side}-app`, browser,
          `while ! test -f /work/ready; do sleep 1; done; node /work/app.mjs ${side} > /work/app.log 2>&1; exec sleep 150`, {},
        { tmp: true, secrets: { APP_PASSWORD: { name: "fixture-db", key: "password" } } })),
      ]);
      assert.ok(db && legacy && target);
      const endpoint = await podIp(cluster, db);
      await cluster.exec(db, ["sh", "-ec", `umask 077
        openssl req -x509 -newkey rsa:2048 -nodes -keyout /work/server.key -out /work/staged.crt -days 1 \
          -subj /CN=db.fixture -addext "subjectAltName=DNS:db.fixture,IP:$1" >/dev/null 2>&1
        mv /work/staged.crt /work/server.crt
        for i in $(seq 1 45); do pg_isready -q -h 127.0.0.1 -U verifier -d parity && exit 0; sleep 1; done
        exit 1`, "cert", endpoint]);
      const sql = (value: string) => cluster.exec(db, ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
        "-U", "verifier", "-d", "parity"], Buffer.from(value));
      const observer = randomBytes(32).toString("hex");
      await sql(`CREATE ROLE live_reader LOGIN PASSWORD '${observer}';
        CREATE TABLE legacy_item(id int PRIMARY KEY, saved boolean NOT NULL);
        CREATE TABLE target_item(LIKE legacy_item INCLUDING ALL);
        INSERT INTO legacy_item VALUES (7,false); INSERT INTO target_item VALUES (7,false);
        GRANT SELECT ON legacy_item TO live_reader;`);
      const ca = await cluster.exec(db, ["cat", "/work/server.crt"]);
      await secret(snapshot, "fixture-reader", { host: "db.fixture", database: "parity", username: "live_reader",
        password: observer, "ca.crt": ca.toString() });
      const dependencies = ["pg", "pg-cloudflare", "pg-connection-string", "pg-int8", "pg-pool", "pg-protocol", "pg-types",
        "pgpass", "postgres-array", "postgres-bytea", "postgres-date", "postgres-interval", "split2", "xtend"];
      const archive = (await promisify(execFile)("tar", ["-cf", "-", ...dependencies.map(name => `node_modules/${name}`)],
        { encoding: "buffer", maxBuffer: 2_000_000 })).stdout;
      await Promise.all([legacy, target].map(async pod => {
        await cluster.exec(pod, ["tar", "-xf", "-", "-C", "/work"], archive);
        await cluster.exec(pod, ["sh", "-ec", 'cat > "/work/$1"', "write", "app.mjs"], Buffer.from(app));
        await cluster.exec(pod, ["sh", "-ec", 'cat > "/work/$1"', "write", "db.crt"], ca);
        await cluster.exec(pod, ["sh", "-ec", 'cat > "/work/$1"', "write", "db.json"], Buffer.from(JSON.stringify(
          { host: endpoint, database: "parity", user: "verifier" })));
        await cluster.exec(pod, ["touch", "/work/ready"]);
      }));
      await cluster.exec(legacy, ["node", "--input-type=module", "-e", `
        import { readFileSync, writeFileSync } from "node:fs";
        for (let i = 0; i < 30; i++) {
          try {
            const { state, at } = JSON.parse(readFileSync("/work/legacy-session.json", "utf8"));
            if (state === "ready") writeFileSync("/work/resume-requested", at);
            if (state === "active") process.exit(0);
          } catch {}
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
        try { console.error(readFileSync("/work/legacy-session.json", "utf8")); } catch {}
        process.exit(1);
      `]).catch(async error => {
        const log = await cluster.exec(legacy, ["tail", "-30", "/work/app.log"]).catch(() => Buffer.alloc(0));
        throw new Error("Synthetic legacy session did not become active.\n" + log.toString(), { cause: error });
      });
      const request = async (operation: string, input: object) => {
        for (let attempt = 0; ; attempt++) {
          const result = JSON.parse((await cluster.exec(legacy, ["node", "--input-type=module", "-e", controller, operation],
            Buffer.from(JSON.stringify(input)))).toString()) as { status: number; evidence: unknown };
          if (result.status !== 429 || attempt === 10) return result;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      };
      assert.equal((await request("discover", { paths: ["/home.do?mode=reviewed", "/entry.do"],
        selectors: ["#data", "#message"] })).status, 200);
      const definition = mutationDefinition.parse({ actionId: `action:${"b".repeat(64)}`, legacy: { method: "POST", path: "/save.do",
        encoding: "form", fields: { id: 7 } }, target: { method: "POST", path: "/save.do", encoding: "form", fields: { id: 7 } },
        snapshot: { legacy: { schema: "public", table: "legacy_item" }, target: { schema: "public", table: "target_item" },
          keys: [{ legacy: "id", target: "id", value: 7 }], columns: [{ legacy: "saved", target: "saved" }] } });
      const candidate = { runId: "replay-fixture", candidateSha: "a".repeat(40), imageDigest: browser.split("@")[1]! };
      const actionId = `action:${"a".repeat(64)}`, screenId = `screen:${"a".repeat(64)}`;
      const manifest = { version: 2 as const, runId: candidate.runId, by: "fixture-approver", at: new Date().toISOString(),
        stateVersion: "a".repeat(64), draftSha256: "b".repeat(64), discoverySha256: "c".repeat(64), blocking: [],
        screenMappings: [{ actionId, screenId, legacyPath: "/entry.do", targetPath: "/entry.do",
          selector: "#data" }],
        actionMappings: [{ actionId, screenId, kind: "rendered-get" as const,
          legacyPath: "/entry.do", targetPath: "/entry.do", legacyAnchor: "#data", targetAnchor: "#data",
          legacyMessages: "#message", targetMessages: "#message", targetApiRoute: "/api/invoice" }], mutations: [definition] };
      await saveReplayApproval(runDir, { ...manifest, sha256: replayDigest(manifest) });
      const locked = await readReplayApproval(runDir, candidate.runId);
      assert.ok(locked);
      const canMutate = mutationPermission({ candidateSha: candidate.candidateSha, actions: locked.mutations },
        [{ action_id: definition.actionId, definition_sha256: mutationDefinitionSha(definition) }]);
      await withCorporateSnapshots({ namespace, endpoint, port: 5432, image: postgres }, "fixture-reader", async legacySnapshot => {
        const result = await collectRuntimeReplay(candidate, { manifest: locked, runDir, session: "fixture", minSsim: 0.99, canMutate },
          { cluster, candidateJob: "target-app", candidateIp: await podIp(cluster, target), postgresPod: db }, browser, async input => {
            const response = await request("replay-capture", input);
            assert.equal(response.status, 200);
            return response.evidence;
          }, legacySnapshot);
        assert.equal(result.passed, true);
        assert.equal(result.observations.length, 3);
        assert.deepEqual(await legacySnapshot(definition.snapshot), [{ id: "7", saved: "true" }]);
      });
      await cluster.exec(legacy, ["test", "!", "-e", "/work/secondary-dispatched"]);
      const receipt = JSON.parse(await readFile(path.join(runDir, "receipts", "live-parity", `${candidate.candidateSha}.json`), "utf8"));
      assert.deepEqual(receipt.blockedPaths, ["/secondary.do"]);
    } finally {
      await Promise.all([cluster.close(), verifyKubectl()(["delete", "namespace", namespace, "--ignore-not-found", "--timeout=60s"]),
        rm(runDir, { recursive: true, force: true })]);
    }
  });
