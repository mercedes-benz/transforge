// Implements compare.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { PNG } from "pngjs";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";

const cellSize = 4;

/** Read Pinned Reference. */
export function readPinnedReference(dir, { file, sha256 }) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*\.png$/.test(file)) throw new Error("Invalid reference PNG filename.");
  const image = path.join(dir, file);
  if (!lstatSync(image).isFile()) throw new Error(`Reference is not a regular file: ${file}.`);
  const data = readFileSync(image);
  if (createHash("sha256").update(data).digest("hex") !== sha256)
    throw new Error(`SHA-256 mismatch for reference ${file}.`);
  return PNG.sync.read(data);
}

function resample(source, width, height) {
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = Math.floor(x * source.width / width), x1 = Math.max(x0 + 1, Math.floor((x + 1) * source.width / width));
    const y0 = Math.floor(y * source.height / height), y1 = Math.max(y0 + 1, Math.floor((y + 1) * source.height / height));
    const sum = [0, 0, 0]; let n = 0;
    for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) { const i = (sy * source.width + sx) * 4; for (let c = 0; c < 3; c++) sum[c] += source.data[i + c]; n++; }
    const o = (y * width + x) * 4;
    for (let c = 0; c < 3; c++) out.data[o + c] = Math.round(sum[c] / n);
    out.data[o + 3] = 255;
  }
  return out;
}

/** Normalize Images. */
export function normalizeImages(ref, game, { width, height }) {
  const normalize = image => image.width === width && image.height === height ? image : resample(image, width, height);
  return [normalize(ref), normalize(game)];
}

/** Perceptual comparison on a coarse grid: only cells with content in either image count, so a black background cannot pass. */
export function compareImages(ref, gameRaw, tolerance = 72, blackLimit = 24) {
  const game = resample(gameRaw, ref.width, ref.height);
  const gw = Math.ceil(ref.width / cellSize), gh = Math.ceil(ref.height / cellSize);
  const a = resample(ref, gw, gh), b = resample(game, gw, gh);
  const diff = new PNG({ width: ref.width, height: ref.height });
  let content = 0, bad = 0;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const i = (y * gw + x) * 4;
    const lum = img => img.data[i] + img.data[i + 1] + img.data[i + 2];
    const hasContent = lum(a) > blackLimit || lum(b) > blackLimit;
    const distance = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
    const mismatched = hasContent && distance > tolerance;
    if (hasContent) content++;
    if (mismatched) bad++;
    for (let py = y * cellSize; py < Math.min(ref.height, (y + 1) * cellSize); py++) for (let px = x * cellSize; px < Math.min(ref.width, (x + 1) * cellSize); px++) {
      const o = (py * ref.width + px) * 4;
      diff.data[o] = mismatched ? 255 : hasContent ? 60 : 0; diff.data[o + 1] = mismatched ? 0 : hasContent ? 160 : 0; diff.data[o + 2] = 0; diff.data[o + 3] = 255;
    }
  }
  return { mismatch: content ? bad / content : 1, contentCells: content, mismatchedCells: bad, ref, game, diff };
}

/** Compare Native Pixels. */
export function compareNativePixels(ref, game) {
  if (ref.width !== game.width || ref.height !== game.height)
    throw new Error(`Canvas is ${game.width}×${game.height}; expected native size ${ref.width}×${ref.height}.`);
  const diff = new PNG({ width: ref.width, height: ref.height });
  let content = 0, bad = 0;
  for (let i = 0; i < ref.data.length; i += 4) {
    const present = [0, 1, 2].some(c => ref.data[i + c] || game.data[i + c]);
    const mismatch = present && [0, 1, 2, 3].some(c => ref.data[i + c] !== game.data[i + c]);
    if (present) content++;
    if (mismatch) bad++;
    diff.data[i] = mismatch ? 255 : 0;
    diff.data[i + 1] = present && !mismatch ? 128 : 0;
    diff.data[i + 3] = 255;
  }
  return { mismatch: content ? bad / content : 1, contentCells: content, mismatchedCells: bad, ref, game, diff };
}
