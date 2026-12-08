// Tests opt-in AKS npm proxy and offline proof configuration.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { checkLockfile, useCache } from "../infra/aks/npm-cache.mjs";

const image = "exampleregistry.azurecr.io/transforge4/npm-proxy@sha256:" + "a".repeat(64);
const render = (...args: string[]) => spawnSync(process.execPath, ["infra/aks/render-npm-proxy.mjs", ...args], { encoding: "utf8" });

test("the opt-in isolated worker npm CLI cache mount is read-only", () => {
  const file = "isolated-worker-npm-cache.patch.yaml";
  const patch = parse(readFileSync(`infra/aks/${file}`, "utf8"));
  assert.equal(patch.metadata, undefined);
  const { containers, volumes } = patch.spec.template.spec;
  assert.deepEqual(containers, [{ name: "worker", env: [
    { name: "TF4_VERIFY_NPM_OFFLINE_CACHE", value: "/tf4-cache/npm" },
    { name: "TF4_VERIFY_NPM_PROXY_CACHE", value: "1" },
  ], volumeMounts: [{ name: "npm-offline-cache", mountPath: "/tf4-cache/npm/_cacache", subPath: "_cacache", readOnly: true }] }]);
  assert.deepEqual(volumes, [{ name: "npm-offline-cache", persistentVolumeClaim: {
    claimName: "tf4-npm-offline-cache", readOnly: true,
  } }]);
  assert.ok(!readFileSync("infra/aks/kustomization.yaml", "utf8").includes(file));
});

test("proxy requires a pinned image and grants distinct least-privilege egress to proxy and warming jobs", () => {
  assert.equal(render(image.replace(/@sha256:.+/, ":unsigned"), "192.0.2.10").status, 1);
  assert.equal(render(image, "0.0.0.0/0").status, 1);
  const rendered = render(image, "192.0.2.10");
  assert.equal(rendered.status, 0, rendered.stderr);
  const config = parse(rendered.stdout);
  assert.ok(config.items.every((item: { metadata: { namespace: string } }) => item.metadata.namespace === "transforge4"));
  const deployment = config.items.find((item: { kind: string }) => item.kind === "Deployment");
  assert.equal(deployment.spec.template.spec.containers[0].image, image);
  assert.deepEqual(deployment.spec.template.spec.containers[0].command, ["verdaccio"]);
  assert.equal(deployment.spec.template.spec.automountServiceAccountToken, false);
  const policies = config.items.filter((item: { kind: string }) => item.kind === "NetworkPolicy");
  assert.deepEqual(policies[0].spec.egress, [{
    to: [{ ipBlock: { cidr: "192.0.2.10/32" } }], ports: [{ protocol: "TCP", port: 443 }],
  }]);
  assert.deepEqual(policies[1].spec.egress, [{
    to: [{ podSelector: { matchLabels: { app: "tf4-npm-proxy" } } }], ports: [{ protocol: "TCP", port: 4873 }],
  }]);
});

const integrity = "sha512-" + Buffer.alloc(64).toString("base64");
const lock = { lockfileVersion: 3, packages: {
  "": {},
  "node_modules/typescript": { integrity, resolved: "https://registry.npmjs.org/typescript/-/typescript-5.7.3.tgz" },
} };

test("cache warm and prove use matching registry keys without modifying the hash-bound input manifests", context => {
  const dir = mkdtempSync(path.join(tmpdir(), "tf4-npm-cache-test-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [JSON.stringify({ private: true }), JSON.stringify(lock)];
  const names = ["package.json", "package-lock.json"];
  for (const [index, name] of names.entries()) writeFileSync(path.join(dir, name), files[index]!);
  const hashes = files.map(data => createHash("sha256").update(data).digest("hex"));
  const cache = path.join(dir, "cache");
  const calls: string[][] = [];
  const install = (command: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }) => {
    assert.equal(command, "npm");
    for (const [index, name] of names.entries())
      assert.equal(readFileSync(path.join(options.cwd, name), "utf8"), files[index]);
    if (args.includes("--prefer-offline")) {
      assert.equal(options.env?.npm_config_loglevel, "verbose");
      assert.equal(options.env?.npm_config_fetch_retries, "0");
    }
    calls.push(args);
    return Buffer.alloc(0);
  };
  assert.throws(() => useCache("warm", dir, cache, ["a".repeat(64), hashes[1]!], install), /SHA-256 mismatch/);
  useCache("warm", dir, cache, hashes, install);
  useCache("prove", dir, cache, hashes, install);
  const [warm, prove] = calls;
  assert.deepEqual(warm?.slice(0, -1), prove?.slice(0, -1));
  assert.ok(prove?.includes("--ignore-scripts"));
  assert.ok(prove?.includes("--replace-registry-host=always"));
  assert.equal(warm?.at(-1), "--prefer-offline");
  assert.equal(prove?.at(-1), "--offline");
});

test("cache CLI runs when launched through a ConfigMap-style symlink", context => {
  const dir = mkdtempSync(path.join(tmpdir(), "tf4-npm-cli-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const projected = path.join(dir, "npm-cache.mjs");
  symlinkSync(path.resolve("infra/aks/npm-cache.mjs"), projected);
  const result = spawnSync(process.execPath, [projected, "warm", dir, dir, "invalid", "invalid"], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Expected warm\|prove/);
});

test("cache rejects non-upstream, linked and integrity-free lock entries", () => {
  const original = lock.packages["node_modules/typescript"];
  assert.doesNotThrow(() => checkLockfile(lock));
  for (const item of [{ ...original, link: true }, { ...original, integrity: "" },
    { ...original, resolved: "https://elsewhere.example.invalid/typescript/-/typescript-5.7.3.tgz" }]) {
    assert.throws(() => checkLockfile({ ...lock, packages: { "": {}, "node_modules/typescript": item } }), /integrity-pinned/);
  }
});
