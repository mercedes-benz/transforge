// Tests salvage check.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkSalvage } from "../src/checks/salvage.ts";
import { fakeSource, png, tempDir } from "./helpers.ts";

test("malformed framemap rows report their first actionable schema issues", async () => {
  const workspace = tempDir("framemap");
  mkdirSync(path.join(workspace, "salvaged"));
  const output = "salvaged/framemap.json";
  writeFileSync(path.join(workspace, output), JSON.stringify({
    kind: "framemap", frames: [{ ref: 1, frameId: null, dy: 0, citation: { unknown: true, reason: "unmapped" } }],
  }));
  const result = await checkSalvage({ workspace, category: "framemap", kind: "framemap", output, declared: [], read: async () => undefined });
  assert.equal(result.ok, false);
  assert.match(result.problems.join("\n"), /frames\.0\.ref.*expected string/);
  assert.match(result.problems.join("\n"), /frames\.0\.dx.*expected number/);
});

test("the salvage check accepts a valid manifest and rejects bad citations, digests, dimensions and undeclared files", async () => {
  const source = fakeSource();
  const read = async (file: string) => { try { return readFileSync(path.join(source.dir, file)); } catch { return undefined; } };
  const workspace = tempDir("workspace");
  mkdirSync(path.join(workspace, "salvaged/art"), { recursive: true });
  const bytes = png(2, 3);
  writeFileSync(path.join(workspace, "salvaged/art/f1.png"), bytes);
  const frame = (over: Record<string, unknown> = {}) => ({ id: "f1", png: "salvaged/art/f1.png", width: 2, height: 3, anchorX: 0, anchorY: 0, palette: ["#000000"],
    sha256: createHash("sha256").update(bytes).digest("hex"), citation: { path: "SRC/GFX.BIN", offset: 0, length: 16 }, ...over });
  const write = (name: string, value: unknown) => writeFileSync(path.join(workspace, `salvaged/${name}.json`), JSON.stringify(value));
  const art = (frames: unknown[]) => { write("art", { kind: "images", frames }); return checkSalvage({ workspace, category: "art", kind: "images", output: "salvaged/art.json", declared: ["SRC/GFX.BIN"], read }); };

  const good = await art([frame()]);
  assert.deepEqual([good.ok, good.problems, good.counts], [true, [], { frames: 1 }]);
  assert.match((await art([frame({ sha256: "0".repeat(64) })])).problems.join(), /sha256 does not match/);
  assert.match((await art([frame({ width: 9 })])).problems.join(), /is 2x3 but the manifest says 9x3/);
  assert.match((await art([frame({ citation: { path: "SRC/GFX.BIN", offset: 60, length: 16 } })])).problems.join(), /beyond its 64 bytes/);
  assert.match((await art([frame({ citation: { path: "SRC/PHYS.ASM", line: 1 } })])).problems.join(), /not a declared source file/);
  assert.match((await art([frame({ citation: { path: "SRC/GFX.BIN", offset: 0, length: 4 }, png: "salvaged/art/none.png" })])).problems.join(), /must be a regular \.png/);

  const records = (value: unknown, citation: unknown) => { write("gameplay", { kind: "records", rules: { walk: { value, unit: "px", citation } } });
    return checkSalvage({ workspace, category: "gameplay", kind: "records", output: "salvaged/gameplay.json", declared: ["SRC/PHYS.ASM"], read }); };
  assert.equal((await records(3, { path: "SRC/PHYS.ASM", line: 1 })).ok, true);
  assert.match((await records(3, { path: "SRC/PHYS.ASM", line: 99 })).problems.join(), /beyond its \d+ lines/);
  assert.match((await records(null, { path: "SRC/PHYS.ASM", line: 1 })).problems.join(), /null exactly when/);
  assert.equal((await records(null, { unknown: true, reason: "not in source" })).ok, true);
  write("gameplay", { skipped: true, reason: "no sources" });
  assert.equal((await checkSalvage({ workspace, category: "gameplay", kind: "records", output: "salvaged/gameplay.json", declared: [], read })).ok, true);
});

test("with a definition pattern a rule must cite the line that defines its symbol", async () => {
  const source = fakeSource();
  const read = async (file: string) => { try { return readFileSync(path.join(source.dir, file)); } catch { return undefined; } };
  const workspace = tempDir("definitions");
  mkdirSync(path.join(workspace, "salvaged"), { recursive: true });
  writeFileSync(path.join(source.dir, "SRC/EQ.ASM"), "walk = 3\nuse walk\n");
  const run = async (rule: Record<string, unknown>) => {
    writeFileSync(path.join(workspace, "salvaged/gameplay.json"), JSON.stringify({ kind: "records", rules: { walk: { unit: "px", ...rule } } }));
    return checkSalvage({ workspace, category: "gameplay", kind: "records", output: "salvaged/gameplay.json", declared: ["SRC/EQ.ASM"],
      read: async file => file === "SRC/EQ.ASM" ? Buffer.from("walk = 3\nuse walk\n") : read(file), definitionPattern: "^\\s*<name>\\s*(=|equ)" });
  };
  assert.equal((await run({ symbol: "walk", value: 3, citation: { path: "SRC/EQ.ASM", line: 1 } })).ok, true);
  assert.match((await run({ symbol: "walk", value: 3, citation: { path: "SRC/EQ.ASM", line: 2 } })).problems.join(), /does not define walk/);
  assert.match((await run({ value: 3, citation: { path: "SRC/EQ.ASM", line: 1 } })).problems.join(), /no symbol/);
  assert.match((await run({ symbol: "walk", value: 3, citation: { path: "SRC/EQ.ASM", offset: 0, length: 4 } })).problems.join(), /not a byte range/);
  assert.equal((await run({ value: null, citation: { unknown: true, reason: "absent" } })).ok, true);
});
