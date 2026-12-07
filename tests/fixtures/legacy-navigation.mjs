// Implements legacy navigation.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { stdout } from "node:process";
import { URL } from "node:url";
import { chromium } from "/opt/agent/node_modules/playwright-core/index.mjs";
import { discoverLegacyClicks } from "/opt/agent/legacy-discovery-clicks.mjs";
import { routeReplay } from "/opt/agent/legacy-replay-network.mjs";
import { observeLegacySession } from "/opt/agent/legacy-session-state.mjs";

let bareGets = 0, mutations = 0, reads = 0;
const menu = '<main id="menu">Menu</main>';
const form = (path, id) => `<form method="post" action="${path}"><input type="hidden" name="token" value="test-only"><button id="${id}">Open</button></form>`;
const server = createServer(async (req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.url === "/home.do" && req.method === "GET") {
    bareGets++;
    return res.end("EXPIRED");
  }
  if (req.url === "/home.do" || req.url === "/report.do") {
    let content = "";
    for await (const chunk of req) content += chunk;
    if (req.method !== "POST" || content !== "token=test-only") return res.end("EXPIRED");
    reads++;
    return res.end(req.url === "/home.do" ?
      menu + form("/report.do", "report").replace("<button", "<button onclick=\"fetch('/change.do',{method:'POST'});\"") :
      menu + '<a id="forbidden" href="/forbidden.do">Other</a><a href="/allowed.do">Allowed</a>');
  }
  if (req.url === "/change.do" || req.url === "/forbidden.do") {
    mutations++;
    return res.end("unexpected");
  }
  if (req.url === "/allowed.do") return res.end(menu);
  if (req.url === "/timeout") return res.end(menu + '<div class="signed-out">EXPIRED</div>');
  res.end(form("/home.do", "sign-in"));
}).listen(0, "127.0.0.1");
await new Promise(resolve => server.on("listening", resolve));
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, chromiumSandbox: false });
try {
  const origin = "http://127.0.0.1:" + server.address().port;
  const baseline = origin + "/home.do";
  const context = await browser.newContext({ serviceWorkers: "block" });
  assert.equal(await (await context.request.get(baseline)).text(), "EXPIRED");
  const network = {};
  const closeSockets = await routeReplay(context, network);
  const page = await context.newPage();
  let verdict;
  const observe = observeLegacySession(page, { url: new URL(baseline), marker: "EXPIRED",
    negativeSelectors: [".signed-out"], protectedRoutes: ["/home.do", "/timeout"], readySelector: "#menu", getProbe: false,
    report: result => { verdict = result; } });
  await page.goto(origin + "/timeout");
  assert.equal(await observe("waiting_auth", { force: true }), "waiting_auth");
  assert.equal(verdict.status, 200);
  assert.equal(verdict.reason, "page-timeout");
  await page.goto(origin + "/login");
  await page.locator("#sign-in").click();
  await page.waitForURL(baseline);
  assert.equal(await observe("waiting_auth"), "ready");
  assert.equal(verdict.status, 200);
  assert.equal(verdict.readyMatched, true);
  assert.equal(observe.currentMethod(), "POST");
  let progress;
  const result = await discoverLegacyClicks(page, baseline, ["/home.do", "/report.do", "/allowed.do"], "EXPIRED",
    [], ["#menu"], [{ path: "/report.do", selector: "#report", method: "POST", fields: { token: null } }],
    network, closeSockets, 8, observe.currentMethod(), counts => { progress = counts; });
  assert.deepEqual(result.pages.map(({ method, path }) => [method, path]),
    [["POST", "/home.do"], ["POST", "/report.do"], ["GET", "/allowed.do"]]);
  assert.deepEqual(progress, { discovered: 3, visited: 3, frontier: 0, blockedMutations: 1 });
  await page.evaluate(async () => { await globalThis.fetch("/change.do", { method: "POST" }).catch(() => {}); });
  assert.equal(mutations, 0);
  assert.equal(reads, 2);
  assert.equal(bareGets, 1);
  stdout.write("Token-gated navigation accepted; HTTP 200 timeout rejected; unapproved submits and GETs blocked.\n");
} finally { await browser.close(); server.close(); }
