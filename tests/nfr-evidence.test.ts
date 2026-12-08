// Tests nfr evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parse } from "yaml";
import { liveNfrPlan, selectLiveNfrPlan } from "../src/checks/live-nfr-plan.ts";
import { measureLiveNfr } from "../src/checks/live-nfr-probes.ts";
import { measureNfrRoleMatrix, measureShiftJisAdapter } from "../src/checks/nfr-evidence.ts";
import type { LockedNfrRules } from "../src/engine/nfr-contract.ts";
import { planNfrTwins, verifyLocalTwinImages } from "../src/engine/nfr-twins.ts";
import { nfrVerdict } from "../src/engine/nfr-verdict.ts";

test("NFR GoRules denies a missing twin, forbidden import, or absent independent evidence", async () => {
  const rules: LockedNfrRules = [
    { id: "roles", mode: "twin-mock", spec: "twin-iam-keycloak", banLegacyLibs: ["legacy"], verifier: "role-matrix" },
    { id: "encoding", mode: "assume", spec: "Shift-JIS adapter", banLegacyLibs: [], verifier: "shift-jis-adapter" },
    { id: "unknown", mode: "provide", spec: "Not a verified behavior", banLegacyLibs: [] },
  ];
  const status = async (overrides = {}) => (await nfrVerdict(rules, {
    functional: { "role-matrix": true, "shift-jis-adapter": true },
    readyTwins: ["twin-iam-keycloak"], libraryScan: [], ...overrides,
  })).map(row => row.passed);
  assert.deepEqual(await status(), [true, true, false]);
  assert.deepEqual(await status({ readyTwins: [] }), [false, true, false]);
  assert.deepEqual(await status({ libraryScan: ["legacy"] }), [false, true, false]);
  assert.deepEqual(await status({ libraryScan: undefined }), [false, true, false]);
  assert.deepEqual(await status({ functional: {} }), [false, false, false]);
});

test("all twins accept immutable references but only provision exact local IDs without pulls", async () => {
  const rules: LockedNfrRules = [{ id: "reports", mode: "twin-mock", spec: "headless-pdf", banLegacyLibs: [] }];
  const image = "sha256:" + "a".repeat(64);
  const registry = "registry.example.test/runtime/node@" + image;
  const planned = (pin: string) => planNfrTwins(rules, { TF4_NFR_PDF_IMAGE: pin });
  await verifyLocalTwinImages(planned(image).images, async ref => {
    assert.equal(ref, image);
    return image;
  });
  await verifyLocalTwinImages(planned(registry).images, async () => assert.fail("Registry digest must not be pulled"));
  await assert.rejects(verifyLocalTwinImages(planned(image).images, async () => undefined), /not present/);
  await assert.rejects(verifyLocalTwinImages(planned(image).images, async () => "sha256:" + "b".repeat(64)), /not present/);
  assert.throws(() => planned("registry.example.test/runtime/node:22"), /digest-pinned image/);
  assert.throws(() => planned("sha256:aaaaaaaaaaaa"), /digest-pinned image/);
  const compose = parse(await readFile("infra/nfr-twins.compose.yaml", "utf8"));
  for (const [name, service] of Object.entries<{ pull_policy: string }>(compose.services))
    assert.equal(service.pull_policy, "never", name);
});

test("NFR role and encoding checkers require real observations, including deny cells and exact non-ASCII bytes", async () => {
  const rows = [{ role: "staff", screen: "dashboard", allowed: true }, { role: "guest", screen: "dashboard", allowed: false }];
  const roles = (role: string) => Promise.resolve(role === "staff" ? { reachedScreen: true, status: 200 } : { reachedScreen: false, status: 403 });
  assert.equal(await measureNfrRoleMatrix(rows, roles), true);
  assert.equal(await measureNfrRoleMatrix(rows.slice(0, 1), roles), false);
  assert.equal(await measureNfrRoleMatrix(rows, () => Promise.resolve({ reachedScreen: true, status: 200 })), false);
  const encoded = new Map([["ABC\r\n", "4142430d0a"], ["日本", "93fa967b"], ["あいう", "82a082a282a4"], ["ｶﾅ", "b6c5"]]);
  const adapter = { encode: async (text: string) => Buffer.from(encoded.get(text)!, "hex"),
    decode: async (bytes: Uint8Array) => new TextDecoder("shift_jis", { fatal: true }).decode(bytes) };
  assert.equal(await measureShiftJisAdapter(adapter), true);
  assert.equal(await measureShiftJisAdapter({ ...adapter, encode: async text => Buffer.from(text, "utf8") }), false);
});

test("NFR twin provisioning plans only declared modules with pinned runtime images", () => {
  const selected: LockedNfrRules = [
    { id: "file", mode: "twin-mock", spec: "minio-s3", banLegacyLibs: [] },
    { id: "roles", mode: "twin-mock", spec: "twin-iam-keycloak", banLegacyLibs: [] },
    { id: "storage", mode: "twin-mock", spec: "minio-s3", banLegacyLibs: [] },
    { id: "mail", mode: "assume", spec: "mailpit-smtp", banLegacyLibs: [] },
  ];
  assert.throws(() => planNfrTwins(selected, { TF4_NFR_S3_IMAGE: "node:latest" }), /digest-pinned image/);
  assert.throws(() => planNfrTwins([{ ...selected[0]!, spec: "unsupported" }], {}), /No approved provisioning adapter/);
  const image = `sha256:${"a".repeat(64)}`;
  assert.deepEqual(planNfrTwins(selected, { TF4_NFR_S3_IMAGE: image }), {
    modules: ["minio-s3"], images: { TF4_NFR_S3_IMAGE: image }, keycloak: true, clock: false,
  });
  assert.equal(planNfrTwins([{ id: "batch", mode: "assume", spec: "02:00 JST",
    assumedTwinModule: "virtual-clock", banLegacyLibs: [] }], {}).clock, true);
});

test("live NFR probes use distinct fixture role credentials and verify both binary directions", async () => {
  const roleMatrix = {
    identityPath: "/identity", roles: [{ id: "staff", tokenEnv: "TF4_NFR_ROLE_STAFF" }, { id: "guest", tokenEnv: "TF4_NFR_ROLE_GUEST" }],
    screens: [{ id: "catalog", path: "/catalog", selector: "#catalog" }],
    cells: [{ role: "staff", screen: "catalog", allowed: true }, { role: "guest", screen: "catalog", allowed: false }],
  };
  const shiftJis = { encodePath: "/exchange/encode", decodePath: "/exchange/decode" };
  const plan = liveNfrPlan.parse({ roleMatrix, shiftJis });
  assert.equal(liveNfrPlan.safeParse({ roleMatrix: { ...roleMatrix, cells: [roleMatrix.cells[0], roleMatrix.cells[0]] } }).success, false);
  assert.equal(selectLiveNfrPlan(plan, [])?.roleMatrix, undefined);
  assert.equal(selectLiveNfrPlan(plan, ["shift-jis-adapter"])?.roleMatrix, undefined);
  const env = { TF4_NFR_ROLE_STAFF: "fixture-staff", TF4_NFR_ROLE_GUEST: "fixture-guest" };
  const encoded = new Map([["ABC\r\n", "4142430d0a"], ["日本", "93fa967b"], ["あいう", "82a082a282a4"], ["ｶﾅ", "b6c5"]]);
  type Input = { kind: string; role: string; token: string; identityPath: string; path: string; hex: string };
  const probe = async (raw: object, fail?: "allow-all" | "bad-decode") => {
    const input = raw as Input;
    if (input.kind === "role") {
      assert.equal(input.token, `fixture-${input.role}`);
      assert.equal(input.identityPath, "/identity");
      assert.equal(input.path, "/catalog");
      return input.role === "staff" || fail === "allow-all" ? { status: 200, reachedScreen: true } : { status: 403, reachedScreen: false };
    }
    const body = Buffer.from(input.hex, "hex");
    return { hex: input.path === shiftJis.encodePath ? encoded.get(body.toString("utf8")) :
      fail === "bad-decode" ? "00" : Buffer.from(new TextDecoder("shift_jis", { fatal: true }).decode(body)).toString("hex") };
  };
  assert.deepEqual(await measureLiveNfr(plan, probe, env), { "role-matrix": true, "shift-jis-adapter": true });
  assert.equal((await measureLiveNfr(plan, input => probe(input, "allow-all"), env))["role-matrix"], false);
  assert.equal((await measureLiveNfr(plan, input => probe(input, "bad-decode"), env))["shift-jis-adapter"], false);
  assert.equal((await measureLiveNfr(plan, probe, { ...env, TF4_NFR_ROLE_GUEST: env.TF4_NFR_ROLE_STAFF }))["role-matrix"], false);
});
