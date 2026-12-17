// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import type { CandidateBinding } from "./legacy-evidence.ts";
import { liveNfrProof, type LiveNfrPlan } from "./live-nfr-plan.ts";
import { measureNfrRoleMatrix, measureShiftJisAdapter } from "./nfr-evidence.ts";
import { replayDeadlineSeconds, type VerifyNamespace } from "./verify-kind.ts";

const name = "runtime-nfr";
const token = z.string().min(1).max(8192).regex(/^[A-Za-z0-9._~+/-]+={0,2}$/);
const cellResult = z.strictObject({ status: z.number().int(), reachedScreen: z.boolean() });
const bytesResult = z.strictObject({ hex: z.string().max(8192).regex(/^(?:[a-f0-9]{2})*$/) });

/** Executes reviewed routes in a verifier job with candidate-only network access. */
export const liveNfrProbeProgram = `
import { readFileSync } from "node:fs";
try {
  const origin = "http://" + process.argv[1] + ":8080";
  const address = path => {
    const url = new URL(path, origin);
    if (url.origin !== origin || url.username || url.password || url.hash) throw new Error();
    return url.href;
  };
  const input = JSON.parse(readFileSync(0, "utf8"));
  async function exactResponse(path, options) {
    const result = await fetch(address(path), { ...options, redirect: "error", signal: AbortSignal.timeout(10000) });
    if (result.status !== 200 || !result.body) throw new Error();
    const body = [];
    let length = 0;
    for await (const chunk of result.body) {
      length += chunk.length;
      if (length > 4096) throw new Error();
      body.push(chunk);
    }
    return Buffer.concat(body);
  }
  if (input.kind === "encoding") {
    const body = await exactResponse(input.path, { method: "POST", headers: { "content-type": input.contentType },
      body: Buffer.from(input.hex, "hex") });
    console.log(JSON.stringify({ hex: body.toString("hex") }));
  } else if (input.kind === "role") {
    const headers = { authorization: "Bearer " + input.token };
    const identity = JSON.parse((await exactResponse(input.identityPath, { headers })).toString("utf8"));
    if (identity.role !== input.role) throw new Error();
    const { chromium } = await import("/opt/agent/node_modules/playwright-core/index.mjs");
    const { replayNetworkPolicy, routeReplay } = await import("/opt/agent/legacy-replay-network.mjs");
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, chromiumSandbox: false });
    try {
      const context = await browser.newContext({ extraHTTPHeaders: headers, serviceWorkers: "block" });
      const policy = replayNetworkPolicy(origin, { paths: [input.path, ...input.reads] });
      await routeReplay(context, { current: policy });
      const page = await context.newPage();
      const response = await page.goto(address(input.path), { waitUntil: "load", timeout: 15000 });
      if (!response || policy.documentRedirect()) throw new Error();
      const status = response.status();
      const marker = page.locator(input.selector).first();
      if (status === 200) await marker.waitFor({ state: "visible", timeout: 5000 });
      console.log(JSON.stringify({ status, reachedScreen: await marker.isVisible() }));
    } finally { await browser.close(); }
  } else throw new Error();
} catch { process.exitCode = 1; }
`;

type Probe = (input: object) => Promise<unknown>;

/** Independently compares probe transport results against the configured matrix and byte vectors. */
export async function measureLiveNfr(plan: LiveNfrPlan, probe: Probe, env: NodeJS.ProcessEnv = process.env) {
  const measured: { "role-matrix"?: boolean; "shift-jis-adapter"?: boolean } = {};
  if (plan.roleMatrix) {
    const { identityPath, roles, screens, cells } = plan.roleMatrix;
    const tokens = new Map(roles.map(role => [role.id, token.safeParse(env[role.tokenEnv]).data]));
    const credentials = [...tokens.values()];
    let pending = Promise.resolve();
    measured["role-matrix"] = credentials.every(Boolean) && new Set(credentials).size === tokens.size &&
      await measureNfrRoleMatrix(cells, (role, screen) => {
        const { path, selector, reads } = screens.find(value => value.id === screen)!;
        const result = pending.then(async () => cellResult.parse(await probe({
          kind: "role", role, token: tokens.get(role), identityPath, path, selector, reads,
        })));
        pending = result.then(() => {}, () => {});
        return result;
      });
  }
  if (plan.shiftJis) {
    const { encodePath, decodePath } = plan.shiftJis;
    const exchange = async (path: string, contentType: string, input: Uint8Array) =>
      Buffer.from(bytesResult.parse(await probe({
        kind: "encoding", path, contentType, hex: Buffer.from(input).toString("hex"),
      })).hex, "hex");
    measured["shift-jis-adapter"] = await measureShiftJisAdapter({
      encode: text => exchange(encodePath, "text/plain; charset=utf-8", Buffer.from(text, "utf8")),
      decode: async bytes => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await exchange(decodePath, "application/octet-stream", bytes)),
    });
  }
  return measured;
}

/** Records evidence after the deployment has established the running candidate image. */
export async function collectLiveNfr(candidate: CandidateBinding, plan: LiveNfrPlan, image: string,
  { cluster, candidateJob, candidateIp }: { cluster: VerifyNamespace; candidateJob: string; candidateIp: string }) {
  await cluster.allowJobConnection(name, candidateJob, 8080);
  const pod = await cluster.job(name, image, "exec sleep infinity", {}, { tmp: true, deadlineSeconds: replayDeadlineSeconds });
  const measured = await measureLiveNfr(plan, async input => {
    const stdout = await cluster.exec(pod, ["node", "--input-type=module", "-e", liveNfrProbeProgram, candidateIp],
      Buffer.from(JSON.stringify(input)), 16_000);
    return JSON.parse(stdout.toString());
  });
  return liveNfrProof(candidate, plan, measured);
}
