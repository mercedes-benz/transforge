// Tests the digest-pinned AKS verifier registry path.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runningVerifierImage } from "../src/checks/verify-kind.ts";
import { aksVerifier, candidateRepository, publishVerifierImage, verifyRegistrySignature } from "../src/checks/verify-registry.ts";

const host = "example.azurecr.io";
const revision = "a".repeat(40);
const digest = "sha256:" + "c".repeat(64);
const repository = `${host}/transforge4/verified-candidate`;
const image = `${repository}@${digest}`;

test("AKS is explicit and preserves the existing kind default", () => {
  assert.equal(aksVerifier({}), undefined);
  assert.equal(candidateRepository(revision), `docker.io/tf4/verified-candidate-${revision}`);
  assert.throws(() => aksVerifier({ TF4_VERIFY_ACR_HOST: host }));
  const env = {
    TF4_VERIFY_AKS_CONTEXT: "tf4-aks", TF4_VERIFY_KUBECONFIG: "/etc/tf4/kubeconfig", TF4_VERIFY_ACR_HOST: host,
  };
  assert.deepEqual(aksVerifier(env), { host, context: "tf4-aks", kubeconfig: "/etc/tf4/kubeconfig" });
  assert.throws(() => aksVerifier({ ...env, TF4_VERIFY_AKS_CONTEXT: "kind-tf4-verify" }));
  assert.throws(() => aksVerifier({ ...env, TF4_VERIFY_ACR_HOST: "https://external.example" }));
});

test("the publisher imports the archive and returns only the verified ACR digest", async () => {
  const archive = Buffer.from("fixture");
  const argsSeen: string[][] = [];
  assert.equal(await publishVerifierImage(host, revision, digest, archive, async (file, args) => {
    assert.equal(file, "regctl");
    argsSeen.push(args);
    if (args[1] === "import") assert.deepEqual(await readFile(args[3]!), archive);
    return digest + "\n";
  }), image);
  const [upload, resolve] = argsSeen;
  assert.deepEqual(upload?.slice(0, 2), ["image", "import"]);
  assert.ok(upload?.[2]?.startsWith(`${repository}:${revision}-`));
  assert.deepEqual(resolve, ["image", "digest", upload?.[2]]);
  await assert.rejects(readFile(upload![3]!), { code: "ENOENT" });
  await assert.rejects(publishVerifierImage(host, revision, digest, archive, async () => "sha256:" + "d".repeat(64)),
    /different candidate digest/);
});

test("AKS requires a signed TF4 digest and rejects runtime identity drift without Docker", async () => {
  const key = "/etc/tf4/cosign.pub";
  await verifyRegistrySignature(host, image, key, async (file, args) => {
    assert.equal(file, "cosign");
    assert.deepEqual(args, ["verify", "--key", key, "--insecure-ignore-tlog=true", image]);
    return "";
  });
  await assert.rejects(verifyRegistrySignature(host, image.replace(host, "other.azurecr.io"), key), /TF4 ACR/);
  await assert.rejects(verifyRegistrySignature(host, image, key, async () => { throw new Error("unsigned"); }), /verified TF4 signature/);
  assert.equal(await runningVerifierImage(image, "containerd://" + image, false), true);
  assert.equal(await runningVerifierImage(image, "containerd://sha256:" + "d".repeat(64), false), false);
});
