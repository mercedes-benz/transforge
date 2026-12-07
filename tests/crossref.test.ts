// Tests crossref.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { crossCheck } from "../src/checks/crossref.ts";
import { compareImages, compareNativePixels, normalizeImages, readPinnedReference } from "../images/shared/compare.mjs";
import { composeRoom } from "../images/shared/compose.mjs";
import { salvageOutputSchema } from "../src/checks/schemas.ts";
import { tempDir } from "./helpers.ts";

const art = { kind: "images", frames: [{ id: "a-1" }, { id: "a-2" }] };
const levels = { kind: "graph", nodes: [{ id: "room-00", data: { tiles: [["0x01", "0x21"]] } }, { id: "room-01" }, { id: "room-02" }],
  links: [{ from: "room-00", to: "room-01" }, { from: "room-01", to: "room-02" }] };
const cite = { path: "x", line: 1 };

test("an explicit comparison grid normalizes both reference and game", () => {
  const reference = new PNG({ width: 2, height: 2 });
  const game = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < reference.data.length; i += 4) reference.data.set([20, 207, 253, 255], i);
  for (let i = 0; i < game.data.length; i += 4) game.data.set([20, 207, 253, 255], i);
  const grid = { width: 1, height: 1 };
  assert.equal(compareNativePixels(...normalizeImages(reference, game, grid)).mismatch, 0);
  game.data[0] = 0;
  assert.equal(compareNativePixels(...normalizeImages(reference, game, grid)).mismatch, 1);
});

test("graph links must name existing rooms and meet minLinkedRooms", () => {
  assert.deepEqual(crossCheck(levels, { minLinkedRooms: 3 }, {}).problems, []);
  assert.match(crossCheck({ ...levels, links: [{ from: "room-00", to: "room-09" }] }, {}, {}).problems.join(), /do not exist: room-00->room-09/);
  assert.match(crossCheck({ ...levels, links: [] }, { minLinkedRooms: 3 }, {}).problems.join(), /Only 0 rooms are linked/);
});

test("independent visual references must match their pinned image hash", () => {
  const dir = tempDir("visual-reference");
  const file = "original-room.png";
  const buffer = PNG.sync.write(new PNG({ width: 1, height: 1 }));
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  writeFileSync(path.join(dir, file), buffer);
  assert.equal(readPinnedReference(dir, { file, sha256 }).width, 1);
  assert.throws(() => readPinnedReference(dir, { file, sha256: "0".repeat(64) }), /SHA-256 mismatch/);
  assert.throws(() => readPinnedReference(dir, { file: "../original-room.png", sha256 }), /Invalid reference PNG filename/);
});

test("composition must resolve art frames and cover every tile type used by the levels", () => {
  const piece = (id: string, frameId: string) => ({ id, layers: [{ frameId, dx: 0, dy: 0, mask: "sta", layer: 0 }], citation: cite });
  const grid = { tileWidth: 4, tileHeight: 4, columns: 2, rows: 1, originX: 0, originY: 0, screenWidth: 8, screenHeight: 4, citation: cite };
  const ok = { kind: "composition", grid, pieces: [piece("0x01", "a-1"), { id: "0x01", layers: [], citation: { unknown: true, reason: "x" } }] };
  assert.equal(salvageOutputSchema("composition").safeParse(ok).success, true);
  assert.match(crossCheck({ ...ok, pieces: [piece("0x02", "a-1")] }, { tileTypeMask: 31 }, { frames: art, tiles: levels }).problems.join(), /no composition piece.*0x01/);
  assert.deepEqual(crossCheck({ ...ok, pieces: [piece("0x01", "a-1")] }, { tileTypeMask: 31 }, { frames: art, tiles: levels }).problems, []);
  const flatLevels = { ...levels, nodes: [{ id: "room-00", data: { tiles: ["0x21"] } }] };
  assert.deepEqual(crossCheck({ ...ok, pieces: [piece("0x01", "a-1")] }, { tileTypeMask: 31 }, { frames: art, tiles: flatLevels }).counts,
    { pieces: 1, tileTypesUsed: 1 });
  assert.match(crossCheck({ ...ok, pieces: [piece("0x01", "zz")] }, { tileTypeMask: 31 }, { frames: art, tiles: levels }).problems.join(), /not in the salvaged art: zz/);
  assert.equal(salvageOutputSchema("composition").safeParse({ ...ok, pieces: [{ id: "0x01", layers: [], citation: cite }] }).success, false);
});

test("framemap must resolve every animation ref to an existing art frame", () => {
  const sequences = { kind: "sequences", sequences: [{ id: "walk", frames: [{ ref: "1" }, { ref: "2" }] }] };
  const row = (ref: string, frameId: string | null) => ({ ref, frameId, dx: 0, dy: 0, citation: frameId ? cite : { unknown: true, reason: "x" } });
  const peers = { frames: art, sequences };
  const full = crossCheck({ kind: "framemap", frames: [row("1", "a-1"), row("2", null)] }, {}, peers);
  assert.deepEqual([full.problems, full.counts.coveragePercent], [[], 100]);
  const partial = crossCheck({ kind: "framemap", frames: [row("1", "nope")] }, {}, peers);
  assert.match(partial.problems.join(), /do not exist: 1->nope/);
  assert.match(partial.problems.join(), /no frame map entry.*2/);
  assert.equal(partial.counts.coveragePercent, 50);
  const duplicate = crossCheck({ kind: "framemap", frames: [row("1", "a-1"), row("1", null), row("2", null)] }, {}, peers);
  assert.match(duplicate.problems.join(), /repeat animation refs: 1/);
});

test("the compositor draws layers by mask and the comparison fails scattered sprites but passes the composed room", () => {
  const run = tempDir("compose");
  mkdirSync(path.join(run, "salvaged/art"), { recursive: true });
  const solid = (w: number, h: number, rgb: number[]) => { const p = new PNG({ width: w, height: h }); for (let i = 0; i < w * h; i++) { p.data.set([...rgb, 255], i * 4); } return PNG.sync.write(p); };
  writeFileSync(path.join(run, "salvaged/art/wall.png"), solid(8, 8, [200, 200, 200]));
  writeFileSync(path.join(run, "salvaged/art/floor.png"), solid(8, 2, [180, 90, 20]));
  writeFileSync(path.join(run, "salvaged/art.json"), JSON.stringify({ frames: [{ id: "wall", png: "salvaged/art/wall.png" }, { id: "floor", png: "salvaged/art/floor.png" }] }));
  writeFileSync(path.join(run, "salvaged/levels.json"), JSON.stringify({ nodes: [{ id: "r0", data: { tiles: [["0x01", "0x02"], ["0x02", "0x01"]] } }] }));
  writeFileSync(path.join(run, "salvaged/composition.json"), JSON.stringify({ grid: { tileWidth: 8, tileHeight: 8, originX: 0, originY: 0, screenWidth: 16, screenHeight: 16 },
    pieces: [{ id: "0x01", layers: [{ frameId: "wall", dx: 0, dy: 0, mask: "sta", layer: 0 }] }, { id: "0x02", layers: [{ frameId: "floor", dx: 0, dy: 6, mask: "ora", layer: 0 }] }] }));
  const reference = composeRoom(run, "first");
  assert.deepEqual([...reference.data.subarray(0, 4)], [200, 200, 200, 255]);
  assert.deepEqual([...reference.data.subarray((6 * 16 + 8) * 4, (6 * 16 + 8) * 4 + 4)], [180, 90, 20, 255]);
  const same = compareImages(reference, PNG.sync.read(PNG.sync.write(reference)));
  assert.equal(same.mismatch, 0);
  const overlay = composeRoom(run, "first", [{ frameId: "wall", x: 0, y: 14, mask: "transparent" }]);
  assert.equal(compareNativePixels(overlay, reference).mismatchedCells, 16);
  const shiftedColor = PNG.sync.read(PNG.sync.write(overlay));
  shiftedColor.data[0] = 199;
  assert.equal(compareNativePixels(overlay, shiftedColor).mismatchedCells, 1);
  assert.throws(() => compareNativePixels(reference, new PNG({ width: 32, height: 32 })), /expected native size 16×16/);
  writeFileSync(path.join(run, "salvaged/levels.json"), JSON.stringify({ nodes: [{ id: "r0", data: {
    columns: 2, tiles: ["0x01", "0x02", "0x02", "0x01"],
  } }] }));
  assert.deepEqual(composeRoom(run, "first").data, reference.data);
  const scattered = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < 64 * 64; i++) scattered.data.set([0, 0, 0, 255], i * 4);
  for (let y = 40; y < 52; y++) for (let x = 2; x < 14; x++) scattered.data.set([255, 255, 255, 255], (y * 64 + x) * 4);
  assert.ok(compareImages(reference, scattered).mismatch > 0.5);
});
