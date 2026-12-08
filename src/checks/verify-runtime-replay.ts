// Implements verify runtime replay.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { writeJson } from "../engine/fsutil.ts";
import { mutationDefinitionSha, type MutationDefinition } from "../engine/legacy-mutation-definition.ts";
import type { readReplayApproval } from "../engine/legacy-replay-review.ts";
import { requestLegacy, waitForLegacySignIn, type ReplayRequest } from "../engine/legacy-session.ts";
import type { CandidateBinding } from "./legacy-evidence.ts";
import { produceSignedParity } from "./legacy-live-observations.ts";
import { liveVerifiers, verifySignedRuntimeEvidence } from "./signed-runtime-evidence.ts";
import { produceDeployment } from "./verify-deployment-producer.ts";
import { pinnedImage, replayDeadlineSeconds, type VerifyNamespace } from "./verify-kind.ts";
import { candidateSnapshots, withCorporateSnapshots } from "./verify-mutation-snapshot.ts";
import { createRuntimeSigner } from "./verify-runtime-signing.ts";

type Manifest = NonNullable<Awaited<ReturnType<typeof readReplayApproval>>>;
type Replay = {
  runDir: string; manifest: Manifest; session: string; minSsim: number;
  secret?: string; canMutate(action: string): boolean;
};
type Resource = { cluster: VerifyNamespace; candidateJob: string; candidateIp: string; postgresPod: string };
type Snapshot = ReturnType<typeof candidateSnapshots>;
type LegacyRequest = (input: ReplayRequest) => Promise<unknown>;
const browserJob = "runtime-browser";
const digest = (data: string) => createHash("sha256").update(data).digest("hex");
const paths = z.array(z.string().max(400).startsWith("/")).max(200);
const action = z.strictObject({ status: z.number().int(),
  value: z.strictObject({ data: z.string().max(64000), messages: z.array(z.string().max(4000)).max(100) }),
  blockedPaths: paths.optional(),
});
const mutationResult = z.strictObject({ status: z.number().int().min(200).max(299),
  authRequired: z.literal(false).optional(), blockedPaths: paths.optional() });

function exactRequest(input: MutationDefinition["legacy"]) {
  const fields = Object.entries(input.fields).sort(([a], [b]) => a.localeCompare(b, "en"));
  const body = input.encoding === "form" ?
    new URLSearchParams(fields.map(([key, value]) => [key, String(value)])).toString() : JSON.stringify(Object.fromEntries(fields));
  return { kind: "mutation" as const, legacyPath: input.path, method: input.method, body, bodySha256: digest(body),
    contentType: input.encoding === "form" ? "application/x-www-form-urlencoded" : "application/json" };
}

const browserProgram = `
import { readFileSync } from "node:fs";
import { chromium } from "/opt/agent/node_modules/playwright-core/index.mjs";
import { captureScreen } from "/opt/agent/interactive-parity.mjs";
import { renderedAction } from "/opt/agent/rendered-action.mjs";
import { replayNetworkPolicy, routeReplay } from "/opt/agent/legacy-replay-network.mjs";
try {
  const origin = "http://" + process.argv[1] + ":8080";
  const input = JSON.parse(readFileSync(0, "utf8"));
  const address = new URL(input.path, origin);
  if (address.origin !== origin) throw new Error();
  if (input.kind === "mutation") {
    const result = await fetch(address, { method: input.method, body: input.body,
      headers: { "content-type": input.contentType }, redirect: "error", signal: AbortSignal.timeout(15000) });
    await result.body?.cancel();
    console.log(JSON.stringify({ status: result.status }));
  } else {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, chromiumSandbox: false });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
      const routes = [input.path, ...(input.api ? [input.api] : [])];
      const policy = replayNetworkPolicy(origin, { paths: routes });
      await routeReplay(context, { current: policy });
      const page = await context.newPage();
      const result = input.kind === "screen" ?
        await captureScreen(page, { address: address.href, read: input.read, inputs: input.inputs }, url => url.href === address.href) :
        await renderedAction(page, address.href, input.read, input.messages, undefined, new URL(input.api, origin).href);
      console.log(JSON.stringify({ ...result, blockedPaths: policy.blocked() }));
    } finally { await browser.close(); }
  }
} catch { process.exitCode = 1; }
`;

/** Collect Runtime Replay. */
export async function collectRuntimeReplay(candidate: CandidateBinding, input: Replay, resource: Resource, browser: string,
  legacy: LegacyRequest, legacySnapshot?: Snapshot) {
  const { manifest, runDir, canMutate, minSsim } = input;
  if (manifest.runId !== candidate.runId || manifest.blocking.length) throw new Error("A complete locked replay manifest is required.");
  const { cluster, candidateJob, candidateIp, postgresPod } = resource;
  await cluster.allowJobConnection(browserJob, candidateJob, 8080);
  const [pod, { keys, signEvidence }] = await Promise.all([
    cluster.job(browserJob, browser, "exec sleep infinity", {}, { tmp: true, deadlineSeconds: replayDeadlineSeconds }),
    createRuntimeSigner(cluster, browser, replayDeadlineSeconds),
  ]);
  const target = async (input: object): Promise<unknown> =>
    JSON.parse((await cluster.exec(pod, ["node", "--input-type=module", "-e", browserProgram, candidateIp],
      Buffer.from(JSON.stringify(input)), 16_000_000)).toString());
  const blocked = new Set<string>();
  const request = async (input: ReplayRequest) => {
    const result = await legacy(input);
    for (const name of z.object({ blockedPaths: paths }).parse(result).blockedPaths) if (blocked.size < 200) blocked.add(name);
    return result;
  };
  const snapshots = candidateSnapshots(cluster, postgresPod);
  const dbAvailable = !!legacySnapshot && manifest.mutations.every(item => canMutate(item.actionId));
  const receipts = await produceSignedParity(candidate, {
    screen: manifest.screenMappings.map(row => ({ id: row.screenId, name: `Reviewed screen ${digest(row.screenId)}`,
      screen: { kind: "screen", legacyPath: row.legacyPath, candidatePath: row.targetPath, read: row.selector, inputs: [] } })),
    api: manifest.actionMappings.map(row => ({
      id: row.actionId, name: `Rendered action ${digest(row.actionId)}`,
      async legacy() {
        const { status, value } = action.parse(await request({ kind: row.kind, legacyPath: row.legacyPath,
          read: row.legacyAnchor, messages: row.legacyMessages }));
        return { status, value };
      },
      async target() {
        const { status, value } = action.parse(await target({ kind: row.kind, path: row.targetPath,
          read: row.targetAnchor, messages: row.targetMessages, api: row.targetApiRoute }));
        return { status, value };
      },
    })),
    db: dbAvailable && legacySnapshot ? manifest.mutations.map(definition => ({
      id: definition.actionId, name: `Approved mutation ${mutationDefinitionSha(definition)}`,
      keys: definition.snapshot.keys.map(key => key.target),
      snapshot: side => (side === "legacy" ? legacySnapshot : snapshots)(definition.snapshot),
      async mutate() {
        if (!canMutate(definition.actionId)) throw new Error("The exact mutation has not been approved.");
        const targetRequest = exactRequest(definition.target);
        mutationResult.parse(await target({ ...targetRequest, path: targetRequest.legacyPath }));
        const mutation = exactRequest(definition.legacy);
        const claims = path.join(runDir, "receipts", "mutation-dispatch");
        await mkdir(claims, { recursive: true, mode: 0o700 });
        const claim = digest(JSON.stringify([candidate.candidateSha, definition.actionId]));
        await writeFile(path.join(claims, claim), mutationDefinitionSha(definition), { flag: "wx", mode: 0o600 });
        mutationResult.parse(await request(mutation));
      },
    })) : [],
  }, {
    observedImageDigest: candidate.imageDigest, minSsim, canMutate, allowMissingDb: true,
    legacyCapture: request, targetCapture: screen => target({ ...screen, path: screen.candidatePath }),
    signEvidence: (verifier, identity, image, tests, evidence) => signEvidence(verifier, identity, image, tests,
      digest(JSON.stringify([manifest.sha256, input.session, evidence, [...blocked].sort()]))),
  });
  const observations = verifySignedRuntimeEvidence(candidate, receipts, keys, true);
  const publicKeys = Object.fromEntries(liveVerifiers.map(id => [id, keys[id].export({ type: "spki", format: "pem" })]));
  await writeJson(path.join(runDir, "receipts", "live-parity", `${candidate.candidateSha}.json`),
    { replaySha256: manifest.sha256, session: input.session, blockedPaths: [...blocked].sort(), publicKeys, observations });
  return { passed: observations.length === liveVerifiers.length, observations };
}

/** Describes runtime Replay Verifier. */
export type RuntimeReplayVerifier = (candidate: CandidateBinding, input: Replay) => ReturnType<typeof collectRuntimeReplay>;

/** Returns configured Runtime Replay. */
export function configuredRuntimeReplay(config?: { browser: string; postgres: string; flyway: string;
  snapshot?: { namespace: string; endpoint: string; port: number } }): RuntimeReplayVerifier | undefined {
  const configured = config?.browser ?? process.env.TF4_VERIFY_BROWSER_IMAGE;
  if (!configured) return;
  const browser = pinnedImage.parse(configured);
  const postgres = pinnedImage.parse(config?.postgres ?? process.env.TF4_VERIFY_POSTGRES_IMAGE);
  const flyway = pinnedImage.parse(config?.flyway ?? process.env.TF4_VERIFY_FLYWAY_IMAGE);
  return async (candidate, input) => {
    await waitForLegacySignIn(input.runDir, input.session);
    const legacy: LegacyRequest = async data => {
      const result = await requestLegacy(input.session, "replay-capture", data);
      if (result.status !== 200) throw new Error("The authenticated legacy session did not return replay evidence.");
      return result.evidence;
    };
    let result: Awaited<ReturnType<typeof collectRuntimeReplay>> | undefined;
    await produceDeployment(candidate, path.join(input.runDir, "target"), { postgres, flyway }, async resource => {
      const execute = (snapshot?: Snapshot) => collectRuntimeReplay(candidate, input, resource, browser, legacy, snapshot);
      const { namespace, endpoint, port } = config ? config.snapshot ?? {} : {
        namespace: process.env.TF4_VERIFY_SNAPSHOT_NAMESPACE, endpoint: process.env.TF4_VERIFY_SNAPSHOT_ENDPOINT,
        port: process.env.TF4_VERIFY_SNAPSHOT_PORT,
      };
      result = input.secret && namespace && endpoint && input.manifest.mutations.length &&
        input.manifest.mutations.every(item => input.canMutate(item.actionId)) ?
        await withCorporateSnapshots({ namespace, endpoint, image: postgres, port: port ?? 5432,
          deadlineSeconds: replayDeadlineSeconds },
          input.secret, execute) : await execute();
    });
    if (!result) throw new Error("The live parity collector did not run.");
    return result;
  };
}
