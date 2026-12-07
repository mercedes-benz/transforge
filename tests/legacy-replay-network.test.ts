// Tests legacy replay network.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { crawlClickNetworkPolicy, replayNetworkPolicy } from "../images/shared/legacy-replay-network.mjs";
import { VerifyNamespace } from "../src/checks/verify-kind.ts";

test("click crawl allows a single exact reviewed form and blocks mutations in other requests", () => {
  const origin = "https://fixture.invalid";
  const frame = {};
  const address = origin + "/start.do?method=start";
  const policy = crawlClickNetworkPolicy(origin, { mainFrame: () => frame }, address, "POST", { serviceId: "home", token: null });
  const request = { address, frame, method: "POST", type: "document", contentType: "application/x-www-form-urlencoded",
    body: Buffer.from("serviceId=home&token=fixture") };
  assert.equal(policy.allow({ ...request, address: origin + "/save.do" }), false);
  assert.equal(policy.allow({ ...request, body: Buffer.from("serviceId=home&token=fixture&method=delete") }), false);
  assert.equal(policy.allow({ ...request, type: "fetch" }), false);
  assert.equal(policy.allow({ ...request, frame: {} }), false);
  assert.equal(policy.allow({ ...request, method: "GET" }), false);
  assert.equal(policy.allow(request), true);
  assert.equal(policy.allow(request), false);
});

test("replay allows only exact reviewed requests and never records query values", () => {
  const origin = "https://fixture.invalid";
  const body = Buffer.from("id=7");
  const approved = { address: origin + "/save.do", method: "POST", contentType: "application/x-www-form-urlencoded",
    bodySha256: createHash("sha256").update(body).digest("hex") };
  const policy = replayNetworkPolicy(origin, { paths: ["/list.do?mode=inbox"], mutation: approved });
  const allowed = (path: string, type: string) => policy.allow({ address: new URL(path, origin).href, method: "GET", type });
  assert.equal(allowed("/list.do?mode=inbox", "document"), true);
  assert.equal(allowed("/list.do?mode=other", "xhr"), false);
  assert.equal(allowed("/secondary.do?value=discard", "fetch"), false);
  assert.equal(allowed("/secondary%2edo;variant", "image"), false);
  assert.equal(allowed("/assets/site.js", "script"), true);
  assert.equal(allowed("https://elsewhere.invalid/assets/site.js", "script"), false);
  assert.equal(policy.allow({ ...approved, body: Buffer.from("id=8"), type: "fetch" }), false);
  assert.equal(policy.allow({ ...approved, body, type: "fetch" }), true);
  assert.equal(policy.allow({ ...approved, body, type: "fetch" }), false);
  policy.block(origin + "/secondary.do?value=discard");
  assert.deepEqual(policy.blocked(), ["/secondary.do"]);
});

test("Crossplane Chromium keeps authenticated replay but blocks secondary Struts requests and redirects",
  { skip: process.env.TF4_VERIFY_REPLAY_NETWORK !== "1", timeout: 180_000 }, async () => {
    const cluster = new VerifyNamespace();
    try {
      await cluster.create();
      const pod = await cluster.job("legacy-route-check", process.env.TF4_VERIFY_BROWSER_IMAGE ?? "", "exec sleep 180", {}, { tmp: true });
      const result = await cluster.exec(pod, ["node", "--input-type=module", "-e", `
        import assert from "node:assert/strict";
        import { createServer } from "node:http";
        import { chromium } from "/opt/agent/node_modules/playwright-core/index.mjs";
        import { replayNetworkPolicy, routeReplay } from "/opt/agent/legacy-replay-network.mjs";
        import { captureScreen } from "/opt/agent/interactive-parity.mjs";
        const visited = [];
        const server = createServer((req, res) => {
          const path = req.url.split("?")[0];
          visited.push(path);
          if (path === "/login") { res.setHeader("set-cookie", "fixture=active; HttpOnly; SameSite=Lax"); res.end(); return; }
          if (req.headers.cookie !== "fixture=active") { res.writeHead(401).end(); return; }
          if (path === "/entry.do") {
            res.setHeader("content-type", "text/html");
            res.end('<main>Authenticated</main><script src="/static.js"></script><img src="/secondary.do?private=discard">');
            return;
          }
          if (path === "/static.js") {
            res.setHeader("content-type", "text/javascript");
            res.end('Promise.allSettled([fetch("/secondary.do?private=discard"), fetch("/redirect.do?mode=approved")]).then(() => document.body.dataset.done = "yes")');
            return;
          }
          if (path === "/redirect.do") { res.writeHead(302, { location: "/redirect-target.do?private=discard" }).end(); return; }
          res.writeHead(500).end("unexpected");
        }).listen(0, "127.0.0.1");
        await new Promise(resolve => server.on("listening", resolve));
        const origin = "http://127.0.0.1:" + server.address().port;
        const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, chromiumSandbox: false });
        try {
          const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
          const state = {};
          await routeReplay(context, state);
          const login = await context.newPage();
          await login.goto(origin + "/login");
          const page = await context.newPage();
          state.current = replayNetworkPolicy(origin, { paths: ["/entry.do", "/redirect.do?mode=approved"] });
          const frame = await captureScreen(page, { address: origin + "/entry.do", read: "main", inputs: [] }, () => true);
          assert.ok(frame.receipt);
          await page.waitForSelector("body[data-done=yes]", { state: "attached" });
          assert.deepEqual(visited.sort(), ["/entry.do", "/login", "/redirect.do", "/static.js"]);
          console.log(JSON.stringify(state.current.blocked()));
        } finally { await browser.close(); server.close(); }
      `]);
      assert.deepEqual(JSON.parse(result.toString()), ["/redirect-target.do", "/redirect.do", "/secondary.do"].sort());
    } finally {
      await cluster.close();
    }
  });
