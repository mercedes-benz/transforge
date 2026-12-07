// Tests apple2 hires.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { decodeHgr, decodeHgrNtsc, unpackHgrPage } from "../playbooks/apple2/hires.mjs";

const pixel = (raster: Uint8Array, x: number, stride = 1, originX = 0) =>
  [...decodeHgr(raster, stride, originX).data.subarray(x * 4, x * 4 + 4)];

test("Apple II artifact color follows horizontal phase and the byte's high bit", () => {
  const low = Uint8Array.of(1), high = Uint8Array.of(129);
  assert.deepEqual(pixel(low, 0), [255, 68, 253, 255]);
  assert.deepEqual(pixel(low, 0, 1, 7), [20, 245, 60, 255]);
  assert.deepEqual(pixel(high, 0), [20, 207, 253, 255]);
  assert.deepEqual(pixel(high, 0, 1, 7), [255, 106, 60, 255]);
  assert.deepEqual(pixel(high, 1), [0, 0, 0, 255]);
  assert.deepEqual(pixel(Uint8Array.of(0x85), 1), [15, 155, 189, 255]);
});

test("white adjacency crosses byte boundaries but never wraps across scanlines", () => {
  const raster = Uint8Array.of(64, 129);
  assert.deepEqual(pixel(raster, 6, 2), [255, 255, 255, 255]);
  assert.deepEqual(pixel(raster, 7, 2), [255, 255, 255, 255]);
  assert.deepEqual(pixel(raster, 6), [255, 68, 253, 255]);
  assert.deepEqual(pixel(raster, 7), [20, 207, 253, 255]);
});

test("HGR page addressing deinterleaves groups of eight, 64 and 128 lines", () => {
  const page = new Uint8Array(8192);
  for (const [offset, value] of [[0, 1], [0x400, 2], [0x80, 3], [40, 4], [80, 5], [0x1ff7, 6]] as const)
    page[offset] = value;
  const raster = unpackHgrPage(page);
  assert.deepEqual([0, 40, 320, 2560, 5120, 7679].map(index => raster[index]), [1, 2, 3, 4, 5, 6]);
  assert.throws(() => unpackHgrPage(new Uint8Array(40)), RangeError);
  assert.throws(() => decodeHgr(Uint8Array.of(0), 40), RangeError);
});

test("NTSC keeps native samples, doubles lines, and shifts the artifact hue with bit 7", () => {
  const stride = 40;
  const raster = Uint8Array.from({ length: stride * 3 }, (_, i) =>
    i >= stride * 2 ? 0 : ((i & 1) ? 0x2a : 0x55) | (i < stride ? 0 : 0x80));
  const { width, height, data } = decodeHgrNtsc(raster);
  assert.deepEqual([width, height], [560, 6]);
  const line = (y: number) => data.subarray(y * width * 4, (y + 1) * width * 4);
  for (const y of [0, 2, 4]) assert.deepEqual(line(y), line(y + 1));
  for (let x = 270; x < 290; x++) {
    const offset = x * 4;
    assert.ok(line(0)[offset]! > line(0)[offset + 1]!);
    assert.ok(line(2)[offset + 2]! > line(2)[offset + 1]! && line(2)[offset + 1]! > line(2)[offset]!);
    assert.deepEqual([...line(4).subarray(offset, offset + 4)], [0, 0, 0, 255]);
  }
  assert.throws(() => decodeHgrNtsc(Uint8Array.of(0), 40), RangeError);
});

test("NTSC fringe extends horizontally without wrapping into the next scanline", () => {
  const { width, data } = decodeHgrNtsc(Uint8Array.of(0, 0xc0, 0, 0), 2);
  assert.ok(data.subarray((width - 8) * 4, width * 4).some((value, i) => i % 4 !== 3 && value));
  assert.ok(data.subarray(width * 8).every((value, i) => value === (i % 4 === 3 ? 255 : 0)));
});
