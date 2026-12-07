// Tests legacy session.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { agentRunManifest, kubectl } from "../src/agents/crossplane.ts";
import { kindBaseline } from "../src/blocks/look-and-feel.ts";
import { currentLegacySession, legacyStatus, resumeLegacySession } from "../src/console/legacy-session.ts";
import { vncPod } from "../src/console/vnc.ts";
import { publishJob, publishTarget } from "../src/engine/publish-target.ts";
import { git } from "../src/engine/fsutil.ts";
import { awaitInitialLegacySignIn, requestLegacy } from "../src/engine/legacy-session.ts";
import { businessSlices, screenVerdict } from "../src/engine/business-parity.ts";
import { models, type NewRunOptions } from "../src/engine/run-options.ts";
import { tempDir } from "./helpers.ts";

test("legacy keepalive observes the operator's page without fetching or navigating during sign-in", async () => {
  const module = "../images/shared/legacy-session-state.mjs";
  const { observeLegacySession } = await import(module);
  const url = new URL("https://legacy.example.test/start");
  const frame = {};
  let address = url.href, visible = true, status = 200, probes = 0, clock = 0;
  const page = Object.assign(new EventEmitter(), {
    url: () => address, mainFrame: () => frame, frames: () => [frame],
    locator: () => ({ isVisible: async () => visible }),
    evaluate: async () => false,
    context: () => ({ request: { get: async (address: string) => {
      probes++;
      return { status: () => status, url: () => address, text: async () => "", dispose: async () => {} };
    } } }),
  });
  Object.assign(frame, { url: page.url, locator: page.locator, evaluate: page.evaluate });
  const observe = observeLegacySession(page, { url, marker: "EXPIRED", readySelector: "#ready", keepaliveMinutes: 1 }, () => clock);
  const navigate = () => {
    const request = { isNavigationRequest: () => true, frame: () => frame, method: () => "GET" };
    page.emit("request", request);
    page.emit("response", { url: page.url, status: () => 200, request: () => request });
    page.emit("framenavigated", frame);
  };
  navigate();
  assert.equal(await observe("waiting_auth"), "ready");
  assert.equal(probes, 1);
  assert.equal(await observe("ready"), "ready");
  assert.equal(await observe("active"), "ready");
  assert.equal(probes, 1);
  status = 401;
  clock += 60_000;
  assert.equal(await observe("active"), "waiting_auth");
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  address = new URL("/login", url).href;
  visible = false;
  navigate();
  clock += 60_000;
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  assert.equal(page.url(), "https://legacy.example.test/login");
  address = "https://identity.example.test/sign-in";
  navigate();
  clock += 60_000;
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  assert.equal(page.url(), "https://identity.example.test/sign-in");
  assert.equal(probes, 3);
  address = url.href;
  visible = true;
  status = 200;
  navigate();
  assert.equal(await observe("waiting_auth"), "ready");
  assert.equal(probes, 4);
});

test("a menu in a same-origin frame makes the session ready unless a same-origin frame shows a timeout", async () => {
  const module = "../images/shared/legacy-session-state.mjs";
  const { observeLegacySession } = await import(module);
  const url = new URL("https://legacy.example.test/");
  let menuVisible = false;
  let timedOut = false;
  let foreignChecks = 0;
  const frame = (address: string, timeout: () => boolean | undefined, visible: (selector: string) => boolean) => ({
    url: () => address,
    evaluate: async () => timeout(),
    locator: (selector: string) => ({ isVisible: async () => visible(selector) }),
  });
  const main = frame(url.href, () => false, selector => selector === ".bb-layout-header");
  const menu = frame("about:srcdoc", () => false, selector => selector === ".layout-menu" && menuVisible);
  const content = frame(new URL("/content", url).href, () => timedOut, () => false);
  const foreign = frame("https://identity.example.test/frame", () => { foreignChecks++; return false; }, () => true);
  const sandboxed = frame(new URL("/sandboxed", url).href, () => undefined, () => true);
  const page = Object.assign(new EventEmitter(), {
    url: () => url.href,
    mainFrame: () => main,
    frames: () => [main, menu, content, foreign, sandboxed],
    locator: main.locator,
    evaluate: main.evaluate,
    context: () => ({ request: { get: async (address: string) => ({
      status: () => 200, url: () => address, text: async () => "", dispose: async () => {},
    }) } }),
  });
  const observe = observeLegacySession(page, { url, marker: "EXPIRED", readySelector: ".layout-menu", keepaliveMinutes: 1 });
  page.emit("response", { url: page.url, status: () => 200,
    request: () => ({ isNavigationRequest: () => true, frame: () => main, method: () => "POST" }) });
  page.emit("framenavigated", main);
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  menuVisible = true;
  assert.equal(await observe("waiting_auth"), "ready");
  timedOut = true;
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  assert.equal(foreignChecks, 0);
});

test("only a ready browser turn accepts a resume request", async () => {
  const root = tempDir("legacy-auth");
  const out = path.join(root, "agent", "001-legacy-session", "output");
  await mkdir(out, { recursive: true });
  const update = (state: string) => writeFile(path.join(out, "legacy-session.json"), JSON.stringify({ state, at: new Date().toISOString() }));
  await update("waiting_auth");
  assert.equal((await currentLegacySession(root))?.state, "waiting_auth");
  assert.equal(await resumeLegacySession(root), false);
  await update("ready");
  assert.equal(await resumeLegacySession(root), true);
  await writeFile(path.join(out, "receipt.json"), "{}");
  assert.equal(await currentLegacySession(root), undefined);
});

test("initial authentication relaunches an expired browser without accepting its state", { timeout: 5000 }, async () => {
  const runs = tempDir("legacy-auth-restart");
  const root = path.join(runs, "restart-fixture");
  const project = { sessionReadySelector: "#workflow" };
  const options: NewRunOptions = { ...models, agentId: "codex", oldApplicationUrl: "https://legacy.example.test/start",
    modes: { sameLookAndFeel: true, salvageAndDomainGraph: true, strictTwinParity: true },
    operator: { computeProfile: "dev-local", authMode: "interactive-novnc", sessionTimeoutPattern: "SESSION_TIMEOUT",
      keepaliveMinutes: 4, embeddingModel: "text-embedding-3-large" } };
  const actions: string[] = [];
  const status = { state: "waiting_auth", at: new Date().toISOString() };
  const startTime = new Date(Date.now() - 1000).toISOString();
  await awaitInitialLegacySignIn({ run: (_name, fn) => fn() }, runs, root, project, options,
    name => actions.push(name), async attempt => { actions.push(`waiting_auth:${attempt}`); },
    async (args, input) => {
      if (args[0] === "apply") {
        assert.ok(input);
        const claim = JSON.parse(input);
        const out = path.join(runs, claim.spec.runDir, "output", "legacy-session.json");
        await writeFile(out, JSON.stringify({ ...status, state: claim.metadata.name.endsWith("-001") ? "waiting_auth" : "connecting" }));
        return "";
      }
      if (args.includes("delete")) {
        actions.push(`delete:${args[4]}`);
        return "";
      }
      const job = args[4];
      if (job === "tf4-restart-fixture-001-job")
        return JSON.stringify({ status: { startTime, conditions: [{ type: "Failed", status: "True" }] } });
      assert.equal(job, "tf4-restart-fixture-002-job");
      assert.equal(legacyStatus(status, await currentLegacySession(root)), status);
      assert.equal((await currentLegacySession(root, "001-legacy-session"))?.state, "waiting_auth");
      const replacement = await currentLegacySession(root);
      assert.ok(replacement);
      assert.ok(replacement.stateFile.endsWith("002-legacy-session/output/legacy-session.json"));
      await writeFile(replacement.stateFile, JSON.stringify({ state: "active", at: new Date().toISOString() }));
      return JSON.stringify({ status: { startTime, active: 1 } });
    });
  assert.deepEqual(actions, ["tf4-restart-fixture-001", "waiting_auth:2", "delete:tf4-restart-fixture-001", "tf4-restart-fixture-002"]);
});

test("publication binds its Secret and bundle only to a single non-forced run branch", () => {
  const repo = "https://git.example.test/work/target";
  const pod = publishJob(repo, "workflow-123").spec.template.spec;
  const container = pod.containers[0]!;
  assert.deepEqual(pod.volumes.find(item => item.name === "credentials")?.secret, { secretName: "tf4-git" });
  assert.deepEqual(container.command.slice(-2), [repo, "tf4/workflow-123"]);
  assert.deepEqual(publishJob(repo, "workflow-123", false, true).spec.template.spec.containers[0]!.command.slice(-2),
    [repo, "tf4/workflow-123-parity-pending"]);
  assert.doesNotMatch(container.command.join(" "), /--force|refs\/heads\/main/);
  assert.equal(pod.automountServiceAccountToken, false);
  const probe = publishJob(repo, "workflow-123", true).spec.template.spec;
  assert.equal(probe.volumes.some(volume => volume.name === "bundle"), false);
  assert.match(probe.containers[0]!.command.join(" "), /ls-remote/);
  assert.throws(() => publishJob(repo, "../main"));
  assert.throws(() => publishJob("https://user@git.example.test/work/target", "workflow-123"));
});

test("business parity requires a cited screen for every slice and checks DOM, input/output and SSIM independently", () => {
  const citation = { path: "struts-config.xml", line: 1 };
  const inventory: Parameters<typeof businessSlices>[0] = { kind: "graph", nodes: [
    { id: "search", data: { kind: "business-slice" }, citation },
    { id: "results", data: { kind: "screen", legacyPath: "/old/search", candidatePath: "/search",
      read: "main", inputs: [{ selector: "input", value: "synthetic" }] }, citation },
  ], links: [{ from: "search", to: "results", label: "has-screen" }] };
  assert.deepEqual(businessSlices(inventory, ["/old/search"]).map(slice => slice.id), ["search"]);
  assert.throws(() => businessSlices(inventory, ["/old/other"]), /approved read-only/);
  assert.throws(() => businessSlices({ ...inventory, links: [] }, ["/old/search"]), /distinct parity screens/);
  const frame = (shade: number) => {
    const png = new PNG({ width: 1280, height: 800 });
    png.data.fill(shade);
    for (let index = 3; index < png.data.length; index += 4) png.data[index] = 255;
    return { image: PNG.sync.write(png).toString("base64"), receipt: "a".repeat(64),
      nodes: [{ tag: "MAIN", parent: "BODY", role: null, rect: [0, 0, 100, 100], style: "block" }] };
  };
  const reference = frame(255);
  assert.equal(screenVerdict(reference, reference, 0.98).passed, true);
  assert.equal(screenVerdict(reference, { ...reference, receipt: "b".repeat(64) }, 0.98).passed, false);
  assert.equal(screenVerdict(reference, { ...reference, nodes: [{ ...reference.nodes[0], tag: "DIV" }] }, 0.98).passed, false);
  assert.equal(screenVerdict(reference, frame(0), 0.98).passed, false);
});

test("host publication uses Git URL rewriting and pushes only the validated commit without force", async context => {
  const root = tempDir("host-publish");
  const candidate = path.join(root, "target");
  const remote = path.join(root, "remote.git");
  git(root, ["init", "--bare", remote]);
  git(root, ["init", candidate]);
  git(candidate, ["commit", "--allow-empty", "-m", "validated"]);
  const commit = git(candidate, ["rev-parse", "HEAD"]);
  const repository = "https://git.example.test/work/target";
  const config = path.join(root, "gitconfig");
  await writeFile(config, `[url "${remote}"]\n    insteadOf = ${repository}\n`);
  const env = { TF4_PUBLICATION_MODE: "host", TF4_CONSOLE_TARGET_REPOS: repository, GIT_CONFIG_GLOBAL: config };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    context.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  await publishTarget(root, repository, "host-run", commit);
  assert.equal(git(remote, ["show-ref", "--heads"]), `${commit} refs/heads/tf4/host-run`);
  git(candidate, ["checkout", "--orphan", "unrelated"]);
  git(candidate, ["commit", "--allow-empty", "-m", "unrelated"]);
  const unrelated = git(candidate, ["rev-parse", "HEAD"]);
  await assert.rejects(publishTarget(root, repository, "other-run", commit), /Host target publication failed/);
  await assert.rejects(publishTarget(root, repository, "host-run", unrelated), /Host target publication failed/);
  assert.equal(git(remote, ["show-ref", "--heads"]), `${commit} refs/heads/tf4/host-run`);
});

test("legacy browser detects a timeout marker and starts a credential-free noVNC Job", {
  skip: process.env.TF4_KIND !== "1", timeout: 75_000,
}, async context => {
  const id = `legacy-fixture-${Date.now()}`;
  const name = `tf4-${id}`;
  const relative = `${id}/agent/001-legacy-session`;
  const root = path.resolve("runs", id);
  const dir = path.resolve("runs", relative);
  const baseline = new URL(await kindBaseline("http://127.0.0.1:1/"));
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    if (req.url === "/sign-in") {
      res.setHeader("Set-Cookie", "fixture=ok; HttpOnly");
      res.end('<main id="workflow">fixture</main>');
    } else {
      res.end(req.headers.cookie?.includes("fixture=ok") ? '<main id="workflow">fixture</main>' :
        '<main>SESSION_TIMEOUT</main><a href="/sign-in">fixture sign-in</a>');
    }
  }).listen(0, baseline.hostname);
  context.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  baseline.port = String(address.port);
  await Promise.all(["input", "workspace", "output"].map(part => mkdir(path.join(dir, part), { recursive: true })));
  await chmod(path.join(dir, "output"), 0o777);
  await writeFile(path.join(dir, "input/task.json"), JSON.stringify({
    baseline, marker: "SESSION_TIMEOUT", readySelector: "#workflow", keepaliveMinutes: 4, readOnlyPaths: ["/screen"],
  }));
  const claim = agentRunManifest({ name, namespace: "tf4", runtime: "legacy-browser",
    image: "tf4/agent-controller-browser:0.1.0", runDir: relative, timeoutSeconds: 60, rawTokenBudget: 1, vnc: true, env: {} });
  assert.equal(claim.spec.secretName, undefined);
  context.after(async () => { await kubectl(["-n", "tf4", "delete", "agentrun", name, "--ignore-not-found", "--wait=false"]); });
  await kubectl(["-n", "tf4", "create", "-f", "-"], JSON.stringify(claim));
  for (let attempt = 0; attempt < 35; attempt++) {
    if ((await currentLegacySession(root))?.state === "waiting_auth" && await vncPod(id)) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.equal((await currentLegacySession(root))?.state, "waiting_auth");
  assert.ok(await vncPod(id));
  assert.equal((await requestLegacy(name, "capture", {
    kind: "screen", legacyPath: "/screen", candidatePath: "/screen", read: "#workflow", inputs: [],
  })).status, 409);
  assert.equal((await requestLegacy(name, "finish")).status, 204);
  await kubectl(["-n", "tf4", "wait", "--for=condition=Complete", `job/${name}-job`, "--timeout=15s"]);
});
