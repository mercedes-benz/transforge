// Tests verify mutation snapshot kind.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import { candidateSnapshots, withCorporateSnapshots } from "../src/checks/verify-mutation-snapshot.ts";
import { snapshotMount, verifyKubectl, VerifyNamespace } from "../src/checks/verify-kind.ts";
import { postgresEnv, postgresJob, postgresScript } from "../src/checks/verify-postgres.ts";

const definition = {
  legacy: { schema: "public", table: "legacy_item" }, target: { schema: "public", table: "target_item" },
  keys: [{ legacy: "legacy_id", target: "id", value: 7 }], columns: [{ legacy: "saved", target: "saved" }],
};

test("missing operator snapshot Secret blocks before verifier work starts", async () => {
  await assert.rejects(withCorporateSnapshots({ image: "", namespace: "", endpoint: "", port: 0 }, undefined,
    async () => assert.fail("Snapshot work must not start.")), /No operator-managed/);
});

test("Crossplane mounts the corporate Secret only in the TLS snapshot job and observes scoped changes",
  { skip: process.env.TF4_VERIFY_SNAPSHOT !== "1", timeout: 240_000 }, async () => {
    const cluster = new VerifyNamespace();
    const namespace = `tf4-snapshot-fixture-${randomBytes(6).toString("hex")}`;
    const snapshot = new VerifyNamespace(undefined, namespace);
    const image = process.env.TF4_VERIFY_POSTGRES_IMAGE ?? "";
    const observer = randomBytes(32).toString("hex");
    const secret = (scope: VerifyNamespace, name: string, stringData: Record<string, string>) =>
      scope.command(["create", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "Secret", metadata: { name }, stringData }));
    try {
      await Promise.all([cluster.create(), snapshot.create()]);
      await cluster.command(["create", "-f", "-"], JSON.stringify({
        apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name: "allow-fixture-snapshot" },
        spec: { podSelector: { matchLabels: { "tf4.transforge.io/verify": postgresJob } }, policyTypes: ["Ingress"],
          ingress: [{ from: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": namespace } } }],
            ports: [{ protocol: "TCP", port: 5432 }] }] },
      }));
      await secret(cluster, "fixture-init", { password: randomBytes(32).toString("hex") });
      const pod = await cluster.job(postgresJob, image, `while ! test -f /work/server.crt; do sleep 1; done
        ${postgresScript} -c ssl=on -c ssl_cert_file=/work/server.crt -c ssl_key_file=/work/server.key`, postgresEnv, {
        postgresSocket: true, secrets: { POSTGRES_PASSWORD: { name: "fixture-init", key: "password" } },
      });
      await cluster.exec(pod, ["sh", "-ec", `umask 077
        openssl req -x509 -newkey rsa:2048 -nodes -keyout /work/server.key -out /work/staged.crt -days 1 \
          -subj /CN=db.fixture -addext subjectAltName=DNS:db.fixture >/dev/null 2>&1
        mv /work/staged.crt /work/server.crt
        for i in $(seq 1 50); do pg_isready -q -h 127.0.0.1 -U verifier -d parity && exit 0; sleep 1; done
        exit 1`]);
      const sql = (value: string) => cluster.exec(pod, ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
        "-U", "verifier", "-d", "parity"], Buffer.from(value));
      await sql(`CREATE ROLE fixture_reader LOGIN PASSWORD '${observer}';
        CREATE TABLE legacy_item(legacy_id bigint PRIMARY KEY, saved boolean NOT NULL);
        CREATE TABLE target_item(id bigint PRIMARY KEY, saved boolean NOT NULL);
        INSERT INTO legacy_item VALUES (7,false), (9,true);
        INSERT INTO target_item VALUES (7,false), (9,true);
        GRANT SELECT ON legacy_item TO fixture_reader;`);
      const certificate = (await cluster.exec(pod, ["cat", "/work/server.crt"])).toString();
      await secret(snapshot, "fixture-observer", { host: "db.fixture", username: "fixture_reader", database: "parity",
        password: observer, "ca.crt": certificate });
      const status = z.object({ status: z.object({ podIP: z.ipv4() }) })
        .parse(JSON.parse((await cluster.command(["get", "pod", pod, "-o", "json"])).toString())).status;
      const target = candidateSnapshots(cluster, pod);
      await withCorporateSnapshots({ namespace, endpoint: status.podIP, port: 5432, image }, "fixture-observer", async legacy => {
        const pods = z.object({ items: z.array(z.object({ spec: z.object({
          volumes: z.array(z.object({ secret: z.object({ secretName: z.string() }).optional() })),
          containers: z.array(z.object({ volumeMounts: z.array(z.object({ mountPath: z.string(), readOnly: z.boolean().optional() })) })),
        }) })).length(1) }).parse(JSON.parse((await snapshot.command(["get", "pods", "-o", "json"])).toString()));
        assert.deepEqual(pods.items[0]!.spec.volumes.flatMap(volume => volume.secret?.secretName ?? []), ["fixture-observer"]);
        assert.deepEqual(pods.items[0]!.spec.containers[0]!.volumeMounts.filter(mount => mount.mountPath === snapshotMount),
          [{ mountPath: snapshotMount, readOnly: true }]);
        assert.deepEqual(await legacy(definition), [{ id: "7", saved: "false" }]);
        assert.deepEqual(await target(definition), await legacy(definition));
        await sql("UPDATE legacy_item SET saved=true WHERE legacy_id=7; UPDATE target_item SET saved=true WHERE id=7;");
        assert.deepEqual(await legacy(definition), [{ id: "7", saved: "true" }]);
        assert.deepEqual(await target(definition), await legacy(definition));
        await sql("GRANT UPDATE ON legacy_item TO fixture_reader;");
        await assert.rejects(legacy(definition), /could not read/);
      });
    } finally {
      await Promise.all([cluster.close(), verifyKubectl()(["delete", "namespace", namespace, "--ignore-not-found", "--timeout=60s"])]);
    }
  });
