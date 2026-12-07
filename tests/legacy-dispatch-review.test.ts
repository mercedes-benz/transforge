// Tests review and inherited legacy dispatch obligations.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { frozenStrutsPairs } from "../src/checks/legacy-dispatch-pairs.ts";
import { artifacts } from "../src/console/artifacts.ts";
import { dispatchParityReport, dispatchPublicationBlock, dispatchRevisionFile, recordDispatchRevision } from "../src/engine/legacy-dispatch-revision.ts";
import type { LegacyEntryPoints } from "../src/engine/legacy-entry-points.ts";
import { verifyLegacyWave } from "../src/engine/legacy-wave.ts";
import { tempDir } from "./helpers.ts";

test("wave wiring reports source-cited review-only obligations without waiving invoked routes or publication", async () => {
  const run = tempDir("dispatch-wave-review"), source = path.join(run, "source"), target = path.join(run, "target");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: source, encoding: "utf8" }).trim();
  await mkdir(source);
  await writeFile(path.join(source, "struts.xml"), `<struts-config><action-mappings>
    <action path="/review" type="Handler" parameter="method"/>
    <action path="/invoked" type="Handler" parameter="method"/>
  </action-mappings></struts-config>`);
  const legacyHandler = `import org.apache.struts.actions.DispatchAction;
    import org.apache.struts.action.ActionMapping;
    import org.apache.struts.action.ActionForm;
    import org.apache.struts.action.ActionForward;
    import javax.servlet.http.HttpServletRequest;
    import javax.servlet.http.HttpServletResponse;
    class Handler extends DispatchAction {
      public ActionForward start(ActionMapping mapping, ActionForm form, HttpServletRequest request, HttpServletResponse response) {
        return null;
      }
      org.slf4j.Logger audit;
      void unsafe(HttpServletRequest request) {
        audit.debug("{}", request.getSession().getId());
        audit.info("{}", request.getParameter("dealer"));
      }
    }`;
  await writeFile(path.join(source, "Handler.java"), legacyHandler);
  await writeFile(path.join(source, "menu.jsp"), '<a href="/review.do?method=${selector}">Review</a>\n' +
    '<a href="/invoked.do?method=start">Start</a>');
  git("init", "-q");
  git("add", "--", "struts.xml", "Handler.java", "menu.jsp");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "freeze");
  const sourceCommit = git("rev-parse", "HEAD");
  await writeFile(path.join(source, "Handler.java"), legacyHandler.replace(/audit\.(debug|info)\(.+\);/g, ""));
  const entryPoints: LegacyEntryPoints = { sourceCommit, version: 1, sha256: "b".repeat(64), screens: [],
    actions: ["review", "invoked"].map(unit => ({ unit,
      java: { key: `${unit}.Controller#start/0`, file: `backend/src/main/java/${unit}/Controller.java` },
      api: { route: `/${unit}`, file: `web/src/${unit}.ts`, exportName: "start" },
    })) };
  const summary = await recordDispatchRevision(run, entryPoints,
    entryPoints.actions.map(({ unit }) => ({ id: unit, name: `struts.xml#/${unit}` })), { tags: [], submitHelpers: [] });
  assert.equal(summary.counts.reviewRequired, 1);
  assert.equal(summary.counts.invoked, 1);
  const parity = await readFile(path.join(run, dispatchParityReport), "utf8");
  assert.match(parity, /## Legacy security findings/);
  assert.match(parity, /\*\*High\*\* — logs a session identifier at Handler\.java:13/);
  assert.match(parity, /\*\*Medium\*\* — logs a request parameter value at Handler\.java:14/);
  for (const { unit, java } of entryPoints.actions) {
    await mkdir(path.dirname(path.join(target, java.file)), { recursive: true });
    await writeFile(path.join(target, java.file), `package ${unit};
      import org.springframework.web.bind.annotation.RestController;
      import org.springframework.web.bind.annotation.PostMapping;
      @RestController class Controller { @PostMapping("/${unit}") String start() { return ""; } }`);
  }
  const build = { passed: false as const, failures: [] };
  const api = entryPoints.actions[1]!.api;
  await mkdir(path.dirname(path.join(target, api.file)), { recursive: true });
  await writeFile(path.join(target, api.file), `export async function start() {
    const response = await fetch("${api.route}"); return response.json();
  }`);
  const wave = await verifyLegacyWave(target, entryPoints, new Set(["review", "invoked"]), [], build);
  const clientRepair = wave.proofRepairs?.find(repair => repair.family === "api-client");
  assert.deepEqual(clientRepair?.pinned, [api.file]);
  assert.equal(clientRepair?.targeted, true);
  assert.match(clientRepair?.failures.join("\n") ?? "", /if \(!response\.ok\) throw[^\n]+before return response\.json\(\)/);
  assert.match(wave.failures.join("\n"), /java-call-graph failed\. Expected: Declare the contracted controller/);
  const npmMiss = "npm offline cache is missing @scope/ui@2.0.0.";
  const npmWave = await verifyLegacyWave(target, entryPoints, new Set(["review", "invoked"]), [],
    { passed: false, failures: [npmMiss] });
  const buildRepair = npmWave.proofRepairs?.find(repair => repair.family === "other");
  assert.ok(buildRepair?.implicated.includes("web/package.json"));
  assert.ok(buildRepair?.implicated.includes("web/package-lock.json"));
  assert.ok(buildRepair?.failures.some(failure => failure.startsWith(npmMiss + " Expected: Keep web/package.json")));
  assert.ok(wave.failures.some(failure => failure.includes("invoked.Controller#start/0") &&
    failure.includes("(/invoked, start) at Handler.java:8")));
  assert.ok(wave.failures.every(failure => !failure.includes("review.Controller#start/0")));
  assert.ok(wave.warnings.some(warning =>
    warning.includes("(/review, start)") && warning.includes("struts.xml:2") &&
    warning.includes("Handler.java:8") && warning.includes("menu.jsp:1")));
  assert.match(await dispatchPublicationBlock(run, entryPoints) ?? "", /review-required/);
  await unlink(path.join(target, entryPoints.actions[1]!.java.file));
  const reviewOnly = await verifyLegacyWave(target, entryPoints, new Set(["review"]), [], build);
  assert.equal(reviewOnly.wiring?.gates["java-call-graph"], "passed");
  assert.equal(reviewOnly.warnings.length, 1);
});

test("Struts obligations bind each frozen path to all compatible public methods, including inherited methods", async () => {
  const run = tempDir("legacy-dispatch-pairs");
  const root = path.join(run, "source");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  await mkdir(path.join(root, "legacy"), { recursive: true });
  const xml = "struts-config.xml";
  await writeFile(path.join(root, xml), `<struts-config><action-mappings>
    <!-- <action path="/page" type="ignored.Comment" parameter="wrong"/> -->
    <action path="/page" type="legacy.Handler" parameter="method"/>
    <action path="/export" type="legacy.Handler" parameter="operation"/>
    <action path="/alias" forward="/export.do?operation=refresh"/>
  </action-mappings></struts-config>`);
  await writeFile(path.join(root, "legacy/Base.java"), `package legacy;
    import org.apache.struts.actions.DispatchAction;
    import org.apache.struts.action.ActionForm;
    class Base extends DispatchAction {
      final Class[] signature = {ActionForm.class, Request.class};
      Base() { types = signature; }
      public String reset(ActionForm form, Request request) { return "ok"; }
      public String refresh(ActionForm form, Request request) { return "ok"; }
      protected String hidden(ActionForm form, Request request) { return "no"; }
    }`);
  const handler = `package legacy;
    import org.apache.struts.action.ActionForm;
    public class Handler extends Base {
      public String refresh(ActionForm form, Request request) { db.load(); return "ok"; }
      public String export(ActionForm form, Request request) { return "ok"; }
      public String ignored(String wrongSignature) { return "no"; }
    }`;
  await writeFile(path.join(root, "legacy/Handler.java"), handler);
  const jsp = "page.jsp";
  await writeFile(path.join(root, jsp), '<a href="/page.do?method=reset">Reset</a>');
  git("init", "-q");
  git("add", xml, "legacy/Base.java", "legacy/Handler.java");
  git("add", jsp);
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "freeze legacy");
  const commit = git("rev-parse", "HEAD");
  await writeFile(path.join(root, "legacy/Handler.java"), handler.replace("export(", "dirtyOnly("));
  await writeFile(path.join(root, jsp), '<a href="/page.do?method=refresh">Refresh</a>');
  const actions = [{ id: "page", name: `${xml}#/page` }, { id: "export", name: `${xml}#/export` },
    { id: "alias", name: `${xml}#/alias` }];
  const profile = { tags: [], submitHelpers: [] };
  const result = await frozenStrutsPairs(root, commit, actions, profile);
  assert.deepEqual(result.unresolved, []);
  assert.deepEqual(result.pairs.map(({ unit, strutsPath, parameter, method, owner }) => [unit, strutsPath, parameter, method, owner]), [
    ["alias", "/alias", "operation", "refresh", "legacy.Handler"],
    ["export", "/export", "operation", "export", "legacy.Handler"],
    ["export", "/export", "operation", "refresh", "legacy.Handler"],
    ["export", "/export", "operation", "reset", "legacy.Base"],
    ["page", "/page", "method", "export", "legacy.Handler"],
    ["page", "/page", "method", "refresh", "legacy.Handler"],
    ["page", "/page", "method", "reset", "legacy.Base"],
  ]);
  assert.deepEqual(result.pairs[0]?.forwardedTo, { ...result.pairs[1]!.configuration, strutsPath: "/export" });
  assert.deepEqual(await frozenStrutsPairs(root, commit, actions.toReversed(), profile), result);
  assert.notEqual(result.pairs[0]?.id, result.pairs[3]?.id);
  assert.deepEqual(result.coverage?.invoked.map(({ id }) => id), [0, 2, 6].map(index => result.pairs[index]?.id));
  assert.deepEqual(result.coverage?.reachableOnly, [1, 3, 4, 5].map(index => result.pairs[index]?.id));
  assert.equal(result.coverage?.invoked[2]?.evidence[0]?.blob, git("rev-parse", commit + ":" + jsp));

  const parent = { sourceCommit: commit, sha256: "c".repeat(64) };
  const summary = await recordDispatchRevision(run, parent, actions, profile);
  assert.deepEqual(summary.counts, {
    invoked: 3, reachableOnly: 4, reviewRequired: 0, dynamic: 0, unmatched: 0, unresolvedMappings: 0, unread: 0,
  });
  const receipt = JSON.parse(await readFile(path.join(run, dispatchRevisionFile), "utf8"));
  assert.equal(receipt.scanned.sha256, result.sha256);
  assert.equal(receipt.parentEntryPointSha256, parent.sha256);
  const evidence = await artifacts(run);
  assert.deepEqual(evidence.dispatchRevision, summary);
  assert.ok(evidence.docs.includes(dispatchParityReport));
  assert.match(await readFile(path.join(run, dispatchParityReport), "utf8"), /Legacy attack surface — 4 reachable-only pairs/);
  assert.match((await dispatchPublicationBlock(run, parent))!, /invoked-pair and reachable-only deny\/404 proofs are not verified/);
  const payload = { ...receipt };
  delete payload.sha256;
  payload.counts.reviewRequired = 1;
  payload.counts.reachableOnly = 3;
  await writeFile(path.join(run, dispatchRevisionFile), JSON.stringify({
    ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
  }));
  assert.match((await dispatchPublicationBlock(run, parent))!, /review-required/);
  assert.match((await dispatchPublicationBlock(run, { ...parent, sha256: "a".repeat(64) }))!, /not bound/);
});
