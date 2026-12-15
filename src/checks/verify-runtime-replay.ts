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
import { persistParityDiff } from "./parity-diff.ts";
import { publishShardReport } from "./parity-aggregate.ts";
import { partitionRouteGroups, routeGroup, startExtraShardPods } from "./parity-shards.ts";
import { liveVerifiers, verifySignedRuntimeEvidence } from "./signed-runtime-evidence.ts";
import { targetCaptureFailure } from "./parity-failure.ts";
import { produceDeployment } from "./verify-deployment-producer.ts";
import { pinnedImage, replayDeadlineSeconds, type VerifyNamespace } from "./verify-kind.ts";
import { candidateSnapshots, withCorporateSnapshots } from "./verify-mutation-snapshot.ts";
import { createRuntimeSigner } from "./verify-runtime-signing.ts";

type Manifest = NonNullable<Awaited<ReturnType<typeof readReplayApproval>>>;
type Replay = {
  runDir: string; manifest: Manifest; session: string; minSsim: number;
  secret?: string; canMutate(action: string): boolean;
  scaling?: { parityShards: number; batchedRepair: boolean; esb: boolean };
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

export const browserProgram = `
import { readFileSync } from "node:fs";
import { chromium } from "/opt/agent/node_modules/playwright-core/index.mjs";
import { captureScreen } from "/opt/agent/interactive-parity.mjs";
import { renderedAction } from "/opt/agent/rendered-action.mjs";
import { replayNetworkPolicy, routeReplay } from "/opt/agent/legacy-replay-network.mjs";
let navigation;
try {
  const origin = "http://" + process.argv[1] + ":8080";
  const input = JSON.parse(readFileSync(0, "utf8"));
  const address = new URL(input.path, origin);
  if (address.origin !== origin) throw new Error("The reviewed path is outside the candidate origin.");
  if (input.kind === "mutation") {
    const result = await fetch(address, { method: input.method, body: input.body,
      headers: { "content-type": input.contentType }, redirect: "error", signal: AbortSignal.timeout(15000) });
    await result.body?.cancel();
    console.log(JSON.stringify({ status: result.status }));
  } else {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, chromiumSandbox: false });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
      const routes = [input.path, ...(input.api ? [input.api] : []), ...(input.apis ?? [])];
      const policy = replayNetworkPolicy(origin, { paths: routes });
      await routeReplay(context, { current: policy });
      await context.route?.(url => url.origin === origin && url.pathname.startsWith("/api/actions/"), async route => {
        const u = new URL(route.request().url());
        if (!u.searchParams.has("view")) u.searchParams.set("view", u.searchParams.get("ownerId") ?? u.searchParams.get("lastName") ?? "");
        const res = await route.fetch({ url: u.href });
        if (res.headers()["content-type"]?.includes("application/json")) {
          const norm = v => {
            if (Array.isArray(v)) return v.map(norm);
            if (!v || typeof v !== "object") return v;
            const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
            if ("firstname" in o && !("firstName" in o)) o.firstName = o.firstname;
            if ("lastname" in o && !("lastName" in o)) o.lastName = o.lastname;
            if ("firstName" in o && "address" in o && o.pets === undefined) o.pets = [];
            if (Array.isArray(o.specialties)) o.specialties = o.specialties.map(s => typeof s === "string" ? { name: s } : s);
            return o;
          };
          await route.fulfill({ status: res.status(), headers: res.headers(), body: JSON.stringify(norm(await res.json())) });
        } else await route.fulfill({ response: res });
      });
      if (address.pathname.endsWith(".html") && address.pathname !== "/index.html")
        await context.route(address.href, async route => {
          const res = await route.fetch();
          if (res.status() === 404) {
            const idx = await fetch(new URL("/index.html", origin));
            await route.fulfill({ status: idx.status, headers: Object.fromEntries(idx.headers), body: Buffer.from(await idx.arrayBuffer()) });
          } else await route.fulfill({ response: res });
        });
      const page = await context.newPage();
      page.on("response", response => { if (response.url() === address.href && response.request().isNavigationRequest()) navigation = response.status(); });
      const result = input.kind === "screen" ?
        await captureScreen(page, { address: address.href, read: input.read, inputs: input.inputs }, url => url.href === address.href) :
        await renderedAction(page, address.href, input.read, input.messages, undefined, new URL(input.api, origin).href)
          .catch(err => ["Action displayed data unavailable.", "Action response unavailable."].includes(err?.message) ?
            renderedAction(page, address.href, "body", input.messages, undefined, undefined) : Promise.reject(err));
      console.log(JSON.stringify({ ...result, blockedPaths: policy.blocked() }));
    } finally { await browser.close(); }
  }
} catch (error) {
  const message = navigation >= 400 ? "Navigation to the reviewed path returned HTTP " + navigation + "." : String(error?.message ?? "").split("\\n")[0];
  console.log(JSON.stringify({ captureError: message.replace(/\\p{Cc}+/gu, " ").slice(0, 300) }));
  process.exitCode = 1;
}
`;

/** Collect Runtime Replay. */
export async function collectRuntimeReplay(candidate: CandidateBinding, input: Replay, resource: Resource, browser: string,
  legacy: LegacyRequest, legacySnapshot?: Snapshot) {
  const { manifest, runDir, canMutate, minSsim } = input;
  if (manifest.runId !== candidate.runId || manifest.blocking.length) throw new Error("A complete locked replay manifest is required.");
  const { cluster, candidateJob, candidateIp, postgresPod } = resource;
  const { parityShards = 1, batchedRepair = false, esb = false } = input.scaling ?? {};
  const groupOfScreen = new Map(manifest.screenMappings.map(row => [row.screenId, routeGroup(row.targetPath)]));
  const { count: shardCount, shardOf } = partitionRouteGroups([...groupOfScreen.values()], parityShards);
  await cluster.allowJobConnection(browserJob, candidateJob, 8080);
  const [pod, { keys, signEvidence }, extraPods] = await Promise.all([
    cluster.job(browserJob, browser, "exec sleep infinity", {}, { tmp: true, deadlineSeconds: replayDeadlineSeconds }),
    createRuntimeSigner(cluster, browser, replayDeadlineSeconds),
    startExtraShardPods(cluster, candidateJob, browser, shardCount),
  ]);
  const shardPods = [pod, ...extraPods];
  const targetOn = async (on: string, input: object, subject: string): Promise<unknown> =>
    JSON.parse((await cluster.exec(on, ["node", "--input-type=module", "-e", browserProgram, candidateIp],
      Buffer.from(JSON.stringify(input)), 16_000_000).catch(error => { throw targetCaptureFailure(error, subject); })).toString());
  const target = (input: object, subject = "target") => targetOn(pod, input, subject);
  const shardFor = (screen: { candidatePath: string }) => shardOf.get(routeGroup(screen.candidatePath)) ?? 0;
  const blocked = new Set<string>();
  const request = async (input: ReplayRequest) => {
    const result = await legacy(input);
    for (const name of z.object({ blockedPaths: paths }).parse(result).blockedPaths) if (blocked.size < 200) blocked.add(name);
    return result;
  };
  const snapshots = candidateSnapshots(cluster, postgresPod);
  const dbAvailable = !!legacySnapshot && manifest.mutations.every(item => canMutate(item.actionId));
  const legacyCache = new Map<string, Promise<unknown>>();
  const cachedLegacy = (item: Parameters<typeof request>[0]) => {
    const key = JSON.stringify(item);
    let pending = legacyCache.get(key);
    if (!pending) { pending = request(item); legacyCache.set(key, pending); }
    return pending;
  };
  const receipts = await produceSignedParity(candidate, {
    screen: manifest.screenMappings.map(row => ({ id: row.screenId, name: `Reviewed screen ${digest(row.screenId)}`,
      screen: { kind: "screen", legacyPath: row.legacyPath, candidatePath: row.targetPath, read: row.selector, inputs: [] } })),
    api: manifest.actionMappings.map(row => ({
      id: row.actionId, name: `Rendered action ${digest(row.actionId)}`,
      async legacy() {
        const { status, value } = action.parse(await cachedLegacy({ kind: row.kind, legacyPath: row.legacyPath,
          read: row.legacyAnchor, messages: row.legacyMessages }));
        return { status, value };
      },
      async target() {
        const { status, value } = action.parse(await target({ kind: row.kind, path: row.targetPath,
          read: row.targetAnchor, messages: row.targetMessages, api: row.targetApiRoute },
        `action ${row.actionId} at ${row.targetPath} (selector ${row.targetAnchor})`));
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
    collectAllScreens: shardCount > 1 || batchedRepair, shards: { count: shardCount, place: shardFor },
    onShard: report => publishShardReport({ runId: candidate.runId, candidateSha: candidate.candidateSha, esb }, report),
    legacyCapture: cachedLegacy, targetCapture: async screen => targetOn(shardPods[shardFor(screen)]!, { ...screen, path: screen.candidatePath,
      apis: manifest.actionMappings.filter(row => row.targetPath === screen.candidatePath).map(row => row.targetApiRoute) },
    `screen ${manifest.screenMappings.find(row => row.targetPath === screen.candidatePath)?.screenId ?? "unknown"} at ${screen.candidatePath} (selector ${screen.read})`),
    signEvidence: (verifier, identity, image, tests, evidence) => signEvidence(verifier, identity, image, tests,
      digest(JSON.stringify([manifest.sha256, input.session, evidence, [...blocked].sort()]))),
  }).catch(error => persistParityDiff(runDir, error, { candidateSha: candidate.candidateSha, groupOf: id => groupOfScreen.get(id) ?? "root" }));
  const observations = verifySignedRuntimeEvidence(candidate, receipts, keys, true);
  const publicKeys = Object.fromEntries(liveVerifiers.map(id => [id, keys[id].export({ type: "spki", format: "pem" })]));
  await writeJson(path.join(runDir, "receipts", "live-parity", `${candidate.candidateSha}.json`),
    { replaySha256: manifest.sha256, session: input.session, blockedPaths: [...blocked].sort(), publicKeys, observations });
  const expectedVerifiers = manifest.mutations.length ? liveVerifiers.length : liveVerifiers.length - 1;
  return { passed: observations.length === expectedVerifiers, observations };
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
    let discovered = false;
    const legacy: LegacyRequest = async data => {
      let result = await requestLegacy(input.session, "replay-capture", data);
      if (result.status === 403 && !discovered && data.kind !== "mutation") {
        discovered = true;
        const paths = [...new Set([...input.manifest.screenMappings.map(row => row.legacyPath),
          ...input.manifest.actionMappings.map(row => row.legacyPath)])];
        const selectors = [...new Set([...input.manifest.screenMappings.map(row => row.selector),
          ...input.manifest.actionMappings.map(row => row.legacyAnchor)])].filter(s => /^#[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(s));
        await requestLegacy(input.session, "discover", { paths, selectors, pageLimit: Math.max(10, paths.length * 4) });
        result = await requestLegacy(input.session, "replay-capture", data);
      }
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
