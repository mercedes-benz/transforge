// Implements compose.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";

const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const isBlack = (data, i) => data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0;

function draw(target, frame, x0, y0, mask, mirror = false) {
  for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
    const tx = x0 + x, ty = y0 + y;
    if (tx < 0 || ty < 0 || tx >= target.width || ty >= target.height) continue;
    const s = (y * frame.width + (mirror ? frame.width - 1 - x : x)) * 4, d = (ty * target.width + tx) * 4;
    const black = isBlack(frame.data, s);
    if (mask === "sta") for (let c = 0; c < 3; c++) target.data[d + c] = frame.data[s + c];
    else if (mask === "and") for (let c = 0; c < 3; c++) target.data[d + c] &= frame.data[s + c];
    else if (mask === "ora") for (let c = 0; c < 3; c++) target.data[d + c] |= frame.data[s + c];
    else if (mask === "xor") for (let c = 0; c < 3; c++) target.data[d + c] = target.data[d + c] ^ frame.data[s + c];
    else if (!black) for (let c = 0; c < 3; c++) target.data[d + c] = frame.data[s + c];
    target.data[d + 3] = 255;
  }
}

/** Generic compositor: draws a room's tiles into a PNG by the salvaged composition layers, honouring each layer's mask. */
export function composeRoom(runDir, room, overlays = []) {
  const salvaged = path.join(runDir, "salvaged");
  const composition = readJson(path.join(salvaged, "composition.json"));
  const levels = readJson(path.join(salvaged, "levels.json"));
  const art = readJson(path.join(salvaged, "art.json"));
  const node = room === "first" ? levels.nodes[0] : levels.nodes.find(item => item.id === room);
  if (!node?.data?.tiles) throw new Error(`The salvaged levels have no room ${room} with tiles.`);
  const { grid } = composition;
  const canvas = new PNG({ width: grid.screenWidth, height: grid.screenHeight });
  for (let i = 3; i < canvas.data.length; i += 4) canvas.data[i] = 255;
  const frames = new Map(art.frames.map(frame => [frame.id, PNG.sync.read(readFileSync(path.join(runDir, frame.png)))]));
  const pieces = new Map(composition.pieces.map(piece => [Number(piece.id), piece]));
  const tiles = node.data.tiles;
  const columns = node.data.columns ?? grid.columns;
  const rows = Array.isArray(tiles[0]) ? tiles : Number.isInteger(columns) && columns > 0 && tiles.length % columns === 0
    ? Array.from({ length: tiles.length / columns }, (_, row) => tiles.slice(row * columns, (row + 1) * columns))
    : null;
  if (!rows || !rows.every(Array.isArray)) throw new Error(`The salvaged room ${room} has an invalid tile grid.`);
  rows.forEach((row, r) => row.forEach((tile, c) => {
    const value = Number(tile);
    const piece = pieces.get(value) ?? pieces.get(value & 0x1f);
    for (const layer of [...(piece?.layers ?? [])].sort((a, b) => a.layer - b.layer)) {
      const frame = frames.get(layer.frameId);
      if (frame) draw(canvas, frame, grid.originX + c * grid.tileWidth + layer.dx, grid.originY + r * grid.tileHeight + layer.dy, layer.mask);
    }
  }));
  for (const { frameId, x, y, mask, mirror } of overlays) {
    const frame = frames.get(frameId);
    if (!frame) throw new Error(`Unknown reference overlay: ${frameId}`);
    draw(canvas, frame, x, y, mask, mirror);
  }
  return canvas;
}
