// Tests legacy replay draft.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { discoverLegacy } from "../images/shared/legacy-discovery.mjs";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { legacyEntryPoints } from "../src/engine/legacy-entry-points.ts";
import { legacyReplayDraft } from "../src/engine/legacy-replay-draft.ts";
import { bindReplayDiscovery } from "../src/engine/legacy-replay-discovery.ts";
import { tempDir } from "./helpers.ts";

test("replay draft cites Struts forwards and JSP menus without promoting a GET link to a safe replay", async () => {
  const root = tempDir("replay-draft");
  const files = {
    "struts-config.xml": '<struts-config><action path="/items/list"><forward path="/items.jsp"/></action><action path="/items/delete"/></struts-config>',
    "items.jsp": '<main id="list"><a href="/sample/items/list.do?method=list">List</a>\n' +
      '<html:link page="/items/delete.do?method=delete">Delete</html:link>\n' +
      '<form action="/items/delete.do"></form><a href="https://other.invalid/items/delete.do">External</a></main>',
  };
  await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(root, file), text)));
  const inventory = extractLegacyInventory(Object.entries(files).map(([file, text]) =>
    ({ path: file, text, encoding: "utf-8" })), { errorCode: /^ERR\d+$/ });
  const entry = legacyEntryPoints(inventory, "a".repeat(40));
  const allow = ["/sample/items/list.do?method=list"];
  const draft = await legacyReplayDraft(root, inventory, entry, allow);
  const list = draft.actions.find(action => action.strutsPath === "/items/list")!;
  const deletion = draft.actions.find(action => action.strutsPath === "/items/delete")!;
  assert.deepEqual(list.proposedDiscoveryPaths, allow);
  assert.deepEqual(list.forwardScreenIds, draft.screens.map(screen => screen.id));
  assert.deepEqual(draft.screens.map(screen => screen.staticAnchors), [["#list"]]);
  assert.deepEqual(deletion.linkHints, [{ file: "items.jsp", line: 2, path: "/items/delete.do" }]);
  assert.deepEqual(deletion.proposedDiscoveryPaths, ["/sample/items/delete.do?method=delete"]);
  assert.equal(deletion.replay, null);
  assert.deepEqual(new Set(draft.blocking), new Set([list.id, deletion.id, ...list.forwardScreenIds]));
  assert.deepEqual(await legacyReplayDraft(root, inventory, entry, [...allow, ...allow]), draft);
  const observation = bindReplayDiscovery(draft, allow, {
    pages: [{ method: "GET", path: allow[0], links: [], anchors: ["#list"] }],
  });
  assert.deepEqual(observation.candidates, [{
    actionId: list.id, screenId: draft.screens[0]!.id, method: "GET", path: allow[0], anchors: ["#list"],
  }]);
  assert.throws(() => bindReplayDiscovery(draft, allow, {
    pages: [{ method: "GET", path: "/items/delete.do", links: [], anchors: [] }],
  }), /unapproved path/);
});

test("session discovery follows only allowlisted links and stops without returning partial evidence on expiry", async () => {
  const origin = "https://fixture.invalid", visited: string[] = [];
  const start = "/start.do?mode=list", next = "/next.do", remaining = "/remaining.do";
  const markup = new Map([
    [start, '<main id="inventory"><a href="/next.do">Next</a><a href="/remaining.do">Later</a>' +
      '<a href="/delete.do">Delete</a><a href="https://outside.invalid/next.do">Outside</a>' +
      '<a href="/log%6Fut.do">Logout</a><form action="/remaining.do"></form></main>'],
    [next, "Session expired: EMA0048"],
  ]);
  const page = { evaluate: async (_callback: unknown, input: { address: string }) => {
    visited.push(input.address);
    return { html: markup.get(input.address.slice(origin.length)) };
  } };
  assert.deepEqual(await discoverLegacy(page, origin + start, [start, next, remaining, "/log%6Fut.do"],
    "EMA0048", ["#inventory"]), { authRequired: true });
  assert.deepEqual(visited, [origin + start, origin + next]);
  visited.length = 0;
  assert.deepEqual(await discoverLegacy(page, origin + start, [start, "/log%6Fut.do"], "EMA0048", ["#inventory"]),
    { pages: [{ method: "GET", path: start, links: [], anchors: ["#inventory"] }] });
  assert.deepEqual(visited, [origin + start]);
  visited.length = 0;
  assert.deepEqual(await discoverLegacy(page, origin + start, [], "EMA0048", ["#inventory"]), { pages: [] });
  assert.deepEqual(visited, []);
  assert.deepEqual(await discoverLegacy(page, origin + start, [start, next, remaining], "EMA0048", ["#inventory"], 1),
    { pages: [{ method: "GET", path: start, links: [next, remaining], anchors: ["#inventory"] }] });
  assert.deepEqual(visited, [origin + start]);
});
