// Tests legacy replay review.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { approveCrawl, crawlSubmission, readCrawlApproval, saveCrawlApproval } from "../src/engine/legacy-replay-allowlist.ts";
import { approveReplay, readReplayApproval, replayInputs, replaySubmission, saveReplayApproval } from "../src/engine/legacy-replay-review.ts";
import { tempDir } from "./helpers.ts";

const file = (payload: object) => ({
  ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
});

test("reviewed replay mappings bind to the exact discovery and leave unmatched inventory blocked", async () => {
  const root = tempDir("replay-review");
  await mkdir(path.join(root, "inventory"));
  const a = "action:" + "1".repeat(64), b = "action:" + "2".repeat(64), s = "screen:" + "3".repeat(64);
  const short = (id: string) => id === a ? "start" : "list";
  const action = (id: string) => ({ id, strutsPath: `/${short(id)}`, source: [{ path: "struts-config.xml", line: 1 }],
    targetApiRoute: `/api/${short(id)}`, proposedDiscoveryPaths: [`/${short(id)}.do`], forwardScreenIds: [s] });
  const draft = file({ version: 1, actions: [action(a), action(b)], screens: [{ id: s, source: [{ path: "view.jsp", line: 1 }] }] });
  const observation = file({ version: 1, draftSha256: draft.sha256, candidates: [a, b].map(actionId => ({
    actionId, screenId: s, path: `/${short(actionId)}.do`, anchors: ["#main"],
  })) });
  await writeFile(path.join(root, "inventory", "replay-manifest-draft.json"), JSON.stringify(draft));
  await writeFile(path.join(root, "inventory", "replay-discovery.json"), JSON.stringify(observation));
  const inputs = await replayInputs(root);
  const mapping = { actionId: a, screenId: s, legacyPath: "/start.do", targetPath: "/home", selector: "#view" };
  const actionCase = (actionId: string) => ({ actionId, screenId: s, legacyPath: `/${short(actionId)}.do`,
    targetPath: `/home?mode=${short(actionId)}`, legacyAnchor: "#main", targetAnchor: "#view",
    legacyMessages: "#errors", targetMessages: "[role=alert]" });
  const submission = replaySubmission.parse({
    stateVersion: "f".repeat(64), draftSha256: draft.sha256, discoverySha256: observation.sha256,
    screenMappings: [mapping], actionMappings: [actionCase(a)],
  });
  const approve = (data: typeof submission) => approveReplay(inputs, "fixture", data, "operator", "2026-01-01T00:00:00.000Z");
  const receipt = approve(submission)!;
  assert.deepEqual(receipt.blocking, [b]);
  assert.equal(approve({ ...submission, screenMappings: [{ ...mapping, legacyPath: "/unreviewed.do" }] }), undefined);
  assert.equal(approve({ ...submission, screenMappings: [mapping, mapping] }), undefined);
  assert.equal(approve({ ...submission, discoverySha256: "e".repeat(64) }), undefined);
  assert.equal(replaySubmission.safeParse({ ...submission, screenMappings: [{ ...mapping, targetPath: "//outside.invalid" }] }).success, false);
  assert.deepEqual(approve({ ...submission, actionMappings: [] })?.blocking, [a, b]);
  assert.equal(approve({ ...submission, actionMappings: [{ ...actionCase(a), legacyAnchor: "#uncited" }] }), undefined);
  assert.equal(approve({ ...submission, actionMappings: [actionCase(a), actionCase(a)] }), undefined);
  assert.equal(approve({ ...submission, screenMappings: [] }), undefined);
  const both = approve({ ...submission, actionMappings: [actionCase(a), actionCase(b)] })!;
  assert.deepEqual(both.blocking, []);
  assert.deepEqual(both.actionMappings.map(row => [row.kind, row.targetApiRoute]), [
    ["rendered-get", "/api/start"], ["rendered-get", "/api/list"],
  ]);
  const request = { method: "POST", encoding: "form", path: "/sample/list.do", fields: { item: 5 } };
  const table = { schema: "public", table: "item" };
  const mutation = { actionId: b, legacy: request, target: { ...request, path: "/api/list" },
    snapshot: { legacy: table, target: table, keys: [{ legacy: "id", target: "id", value: 5 }],
      columns: [{ legacy: "count", target: "count" }] } };
  const withMutation = replaySubmission.parse({ ...submission, mutations: [mutation] });
  assert.deepEqual(approve(withMutation)?.blocking, []);
  assert.equal(approve({ ...withMutation, actionMappings: [actionCase(a), actionCase(b)] }), undefined);
  assert.equal(approve({ ...withMutation, mutations: withMutation.mutations.map(item => ({
    ...item, target: { ...item.target, path: "/api/other" },
  })) }), undefined);
  await saveReplayApproval(root, receipt);
  assert.deepEqual(await readReplayApproval(root, "fixture"), receipt);
  await assert.rejects(saveReplayApproval(root, receipt), { code: "EEXIST" });
  await writeFile(path.join(root, "replay-manifest.json"), JSON.stringify({ ...receipt, blocking: [] }));
  await assert.rejects(readReplayApproval(root, "fixture"), /integrity/);
});

test("operator crawl approval locks only ticked action URLs and rejects an altered draft or URL", async () => {
  const root = tempDir("crawl-approval");
  const actionId = "action:" + "1".repeat(64);
  const approved = { actionId, path: "/start.do?method=show" };
  const draft = {
    version: 1 as const, sha256: "a".repeat(64), screens: [],
    actions: [{ id: actionId, strutsPath: "/start", source: [], targetApiRoute: "/api/start",
      proposedDiscoveryPaths: [approved.path, "/start.do?method=save"], forwardScreenIds: [] }],
  };
  const submission = crawlSubmission.parse({ stateVersion: "b".repeat(64), draftSha256: draft.sha256, approved: [approved] });
  const review = (data: typeof submission) => approveCrawl(draft, "fixture", data, "operator", "2026-01-01T00:00:00.000Z");
  const receipt = review(submission)!;
  assert.deepEqual(receipt.approved, [approved]);
  assert.deepEqual(review({ ...submission, approved: [] })?.approved, []);
  assert.equal(review({ ...submission, approved: [{ ...approved, path: "/start.do?method=default" }] }), undefined);
  assert.equal(review({ ...submission, approved: [approved, approved] }), undefined);
  assert.equal(review({ ...submission, draftSha256: "c".repeat(64) }), undefined);
  assert.equal(crawlSubmission.safeParse({ ...submission, approved: [{ ...approved, path: "/log%6fut.do" }] }).success, false);
  await saveCrawlApproval(root, receipt);
  assert.deepEqual(await readCrawlApproval(root, "fixture"), receipt);
  await assert.rejects(saveCrawlApproval(root, receipt), { code: "EEXIST" });
});
