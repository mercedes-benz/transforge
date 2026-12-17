// Implements legacy session.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { z } from "zod";
import { dirs, writeOutputs } from "./contract.mjs";
import { captureScreen } from "./interactive-parity.mjs";
import { discoverLegacy } from "./legacy-discovery.mjs";
import { discoverLegacyClicks } from "./legacy-discovery-clicks.mjs";
import { submitLegacyForm } from "./legacy-form-auth.mjs";
import { replayNetworkPolicy, routeReplay } from "./legacy-replay-network.mjs";
import { renderedAction } from "./rendered-action.mjs";
import { initialOpening, observeLegacySession } from "./legacy-session-state.mjs";
import { captureSignInRegion, writeSignInSnapshot } from "./legacy-signin-snapshot.mjs";

const screenCase = z.strictObject({ kind: z.literal("screen"), legacyPath: z.string().max(400), candidatePath: z.string().max(400),
  read: z.string().min(1).max(120), inputs: z.array(z.strictObject({
    selector: z.string().min(1).max(120), value: z.string().max(120),
  })).max(8).default([]), layout: z.boolean().optional() });
const actionCase = z.strictObject({ kind: z.literal("rendered-get"), legacyPath: z.string().max(400),
  read: z.string().min(1).max(120), messages: z.string().min(1).max(120) });
const mutationCase = z.strictObject({ kind: z.literal("mutation"), legacyPath: z.string().max(400),
  method: z.enum(["POST", "PUT", "PATCH", "DELETE"]), body: z.string().max(100_000),
  bodySha256: z.string().regex(/^[a-f0-9]{64}$/), contentType: z.enum(["application/json", "application/x-www-form-urlencoded"]) });
const replayCase = z.discriminatedUnion("kind", [screenCase, actionCase, mutationCase]);

/** Returns legacy Session. */
export async function legacySession(task, { headless = false, output = dirs.output } = {}) {
  const startedAt = new Date().toISOString();
  const { baseline, marker, readySelector, keepaliveMinutes, readOnlyPaths = [], getProbe,
    protectedRoutes, negativeSelectors, entryPath, navigation, crawlClicks = [], visionSelector } = task;
  const url = new URL(baseline);
  const username = process.env.TF4_FORM_USERNAME;
  const password = process.env.TF4_FORM_PASSWORD;
  delete process.env.TF4_FORM_USERNAME;
  delete process.env.TF4_FORM_PASSWORD;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    headless, chromiumSandbox: false, args: ["--window-size=1280,800"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
  const network = {};
  const closeSockets = await routeReplay(context, network);
  const page = await context.newPage();
  const probeLog = path.join(output, "legacy-session-probes.ndjson");
  let probe, attestation, opening = initialOpening(task);
  const observe = observeLegacySession(page, { url, marker, readySelector, keepaliveMinutes,
    getProbe, protectedRoutes, negativeSelectors, entryPath, operatorPage: () => !opening,
    report: verdict => {
      if (JSON.stringify(verdict) === JSON.stringify(probe)) return;
      probe = verdict;
      appendFileSync(path.join(output, "legacy-session-navigation.ndjson"),
        JSON.stringify({ ...verdict, checkedAt: new Date().toISOString() }) + "\n", { mode: 0o600 });
    },
    recordProbe: verdict => appendFileSync(probeLog, JSON.stringify(verdict) + "\n", { mode: 0o600 }) });
  const approved = new Set(readOnlyPaths.map(relative => new URL(relative, url).href));
  const discovered = new Set(), blocked = new Set();
  let state, at, busy, finished;
  const file = path.join(output, "legacy-session.json");
  let previous;
  function update(next) {
    if (state !== next) at = new Date().toISOString();
    state = next;
    if (next !== "ready" && next !== "active") attestation = undefined;
    const evidence = JSON.stringify({ state, at, probe, attestation });
    if (evidence === previous) return;
    writeFileSync(file + ".next", evidence);
    renameSync(file + ".next", file);
    previous = evidence;
  }
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    if (req.headers["x-tf4-controller"] !== "1" || req.headers.origin) {
      res.writeHead(403).end(); return;
    }
    if (req.url === "/finish") { finished = true; res.writeHead(204).end(); return; }
    if (req.url === "/signin-snapshot") {
      if (!visionSelector || state !== "active" || busy) { res.writeHead(409).end(); return; }
      busy = true;
      try {
        const detected = await observe(state);
        if (detected !== "ready") update(detected);
        const current = () => probe?.reason === "passed" ? observe.currentDocument() : undefined;
        const snapshot = detected === "ready" && await captureSignInRegion(page, visionSelector, current);
        if (!snapshot || await observe(state) !== "ready" || current()?.document !== snapshot.document) {
          res.writeHead(422).end(); return;
        }
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(writeSignInSnapshot(output, snapshot)));
      } catch { res.writeHead(422).end(); }
      finally { busy = false; }
      return;
    }
    if (req.url === "/attest-sign-in") {
      if (state === "active") { res.writeHead(409).end(); return; }
      if (busy) { res.writeHead(429).end(); return; }
      busy = true;
      try {
        const detected = await observe(state, { force: true });
        if (detected === "ready") {
          attestation = { method: "operator-attested", at: new Date().toISOString() };
          appendFileSync(path.join(output, "legacy-session-attestations.ndjson"),
            JSON.stringify(attestation) + "\n", { mode: 0o600 });
        }
        update(detected);
        res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
      } catch { res.writeHead(422).end(); }
      finally { busy = false; }
      return;
    }
    if (!["/capture", "/discover", "/replay-capture"].includes(req.url) || state !== "active") { res.writeHead(409).end(); return; }
    if (busy) { res.writeHead(req.url === "/replay-capture" ? 429 : 409).end(); return; }
    busy = true;
    try {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > (req.url === "/capture" ? 16_384 : 1_000_000)) { res.writeHead(413).end(); return; }
      }
      const input = JSON.parse(body);
      if (req.url === "/discover") {
        const crawlFile = path.join(output, "crawl-progress.json");
        let lastProgress;
        const progress = counts => {
          const key = JSON.stringify(counts);
          if (lastProgress === key) return;
          writeFileSync(crawlFile + ".next", JSON.stringify({ ...counts, at: new Date().toISOString() }));
          renameSync(crawlFile + ".next", crawlFile);
          lastProgress = key;
        };
        const result = await (navigation === "click"
          ? discoverLegacyClicks(page, url.href, input.paths, marker, negativeSelectors, input.selectors, crawlClicks,
            network, closeSockets, input.pageLimit, observe.currentMethod(), progress).finally(() => { network.crawl = undefined; })
          : discoverLegacy(page, url.href, input.paths, marker, input.selectors, input.pageLimit, progress));
        if (result.authRequired) { update("waiting_auth"); res.writeHead(401).end(); }
        else {
          discovered.clear();
          for (const row of result.pages) discovered.add(new URL(row.path, url).href);
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        return;
      }
      const screen = (req.url === "/capture" ? screenCase : replayCase).parse(input);
      const address = new URL(screen.legacyPath, url);
      const allowed = req.url === "/replay-capture" ? discovered : approved;
      if (address.origin !== url.origin || address.username || address.password || address.hash ||
          (screen.kind !== "mutation" && !allowed.has(address.href)) ||
          (screen.kind === "mutation" && !/^\/(?!\/)[A-Za-z0-9._/-]+$/.test(screen.legacyPath))) {
        res.writeHead(403).end(); return;
      }
      const authStatus = req.url === "/capture" ? 409 : 401;
      const policy = replayNetworkPolicy(url.origin, screen.kind === "mutation" ?
        { paths: [], mutation: { ...screen, address: address.href } } : { paths: [screen.legacyPath] });
      network.current = policy;
      const existingPages = new Set(context.pages());
      let result;
      try {
        await closeSockets();
        const replayPage = await context.newPage();
        if (screen.kind === "mutation") {
          await replayPage.route(address => address.href === url.href, route => route.request().isNavigationRequest() && route.request().method() === "GET"
            ? route.fulfill({ contentType: "text/html", body: "<html></html>" }) : route.fallback(), { times: 1 });
          await replayPage.goto(url.href);
          result = await replayPage.evaluate(async ({ address, method, body, contentType }) => {
            const response = await fetch(address, { method, body, headers: { "content-type": contentType }, redirect: "error",
              credentials: "same-origin", signal: globalThis.AbortSignal.timeout(15000) });
            return { status: response.status, authRequired: [401, 403].includes(response.status) };
          }, { address: address.href, ...screen });
          if (!policy.mutationDispatched()) throw new Error("Approved mutation was not dispatched.");
        } else if (screen.kind === "rendered-get") {
          result = await renderedAction(replayPage, address.href, screen.read, screen.messages, marker);
        } else {
          result = await captureScreen(replayPage, { ...screen, address: address.href }, check => check.href === address.href, marker);
        }
      } catch (error) {
        if (!policy.documentRedirect()) throw error;
        result = { authRequired: true };
      } finally {
        try {
          await Promise.all(context.pages().filter(page => !existingPages.has(page)).map(page => page.close()));
          if (!context.pages().some(page => !existingPages.has(page))) network.current = undefined;
        } finally {
          for (const path of policy.blocked()) if (blocked.size < 200) blocked.add(path);
        }
      }
      if (network.current) throw new Error("A replay page remained open.");
      if (result.authRequired) { update("waiting_auth"); res.writeHead(authStatus).end(); }
      else res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ...result, blockedPaths: policy.blocked() }));
    } catch { res.writeHead(422).end(); }
    finally { busy = false; }
  }).listen(3771, "127.0.0.1");
  try {
    if (task.form) {
      await submitLegacyForm(page, url, task.form, username, password);
      opening = false;
      await page.goto(url.href, { timeout: 15000 }).catch(() => {});
    } else {
      await page.goto(entryPath ? new URL(entryPath, url).href : url.href).catch(() => {});
      opening = false;
    }
    while (!finished) {
      if (busy) { await delay(1000); continue; }
      busy = true;
      try {
        const detected = await observe(state);
        if (detected !== "ready" || state !== "active") update(detected);
        if (state === "ready") {
          let requested;
          try { requested = readFileSync(path.join(output, "resume-requested"), "utf8"); } catch { /* operator has not resumed */ }
          if (requested === at) update("active");
        }
      } finally { busy = false; }
      await delay(1000);
    }
  } finally { server.close(); await browser.close(); }
  writeOutputs({ status: "completed", summary: "Operator verified the legacy session.",
    receipt: { runtime: "legacy-browser", model: "none", usage: { input: 0, cached: 0, output: 0 }, blockedPaths: [...blocked].sort(),
      startedAt, finishedAt: new Date().toISOString() } }, output);
}
