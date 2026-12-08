// Implements verify runtime signing.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { liveVerifiers, receiptSigner, type LiveVerifier } from "./signed-runtime-evidence.ts";
import { pinnedImage, verifierSigningMount, verifierSigningSecret, type VerifyNamespace } from "./verify-kind.ts";

const signInPod = `
import { sign } from "node:crypto";
import { readFileSync } from "node:fs";
try {
  const payload = readFileSync(0);
  if (payload.length > 1000000) throw new Error();
  const key = readFileSync(process.argv[1]);
  process.stdout.write(sign(null, payload, key).toString("base64url"));
} catch { process.exitCode = 1; }
`;

/** Create Runtime Signer. */
export async function createRuntimeSigner(cluster: VerifyNamespace, image: string, deadlineSeconds?: number) {
  pinnedImage.parse(image);
  const keys = {} as Record<LiveVerifier, KeyObject>;
  const data = {} as Record<LiveVerifier, string>;
  for (const verifier of liveVerifiers) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    keys[verifier] = publicKey;
    data[verifier] = Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
  }
  try {
    await cluster.command(["create", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "Secret", immutable: true,
      metadata: { name: verifierSigningSecret }, data }));
  } catch {
    throw new Error("Could not create the verifier-only signing Secret.");
  }
  const pod = await cluster.signingJob(image, deadlineSeconds);
  const signEvidence = receiptSigner(keys, async (verifier, payload) => {
    try {
      return (await cluster.exec(pod, ["node", "--input-type=module", "-e", signInPod,
        `${verifierSigningMount}/${verifier}`], payload, 1000)).toString();
    } catch {
      throw new Error("The verifier signing job could not sign the receipt.");
    }
  });
  return { keys, signEvidence };
}
