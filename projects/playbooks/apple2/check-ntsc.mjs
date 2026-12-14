// Implements check ntsc.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Buffer } from "node:buffer";
import console from "node:console";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { PNG } from "pngjs";
import { compareNativePixels } from "../../../images/shared/compare.mjs";
import { decodeHgrNtsc, unpackHgrPage } from "./hires.mjs";

const [pageFile, shaderFile] = process.argv.slice(2);
if (!pageFile || !shaderFile)
  throw new Error("Usage: node projects/playbooks/apple2/check-ntsc.mjs <base64-page.json> <line-doubled-emulator-shader.png>");

const page = readFileSync(pageFile);
const shader = readFileSync(shaderFile);
const raster = unpackHgrPage(Buffer.from(JSON.parse(page), "base64"));
const decoded = decodeHgrNtsc(raster);
const { mismatch, contentCells, mismatchedCells } = compareNativePixels(PNG.sync.read(shader), decoded);
const maxExactMismatch = 0.10;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const passed = mismatch <= maxExactMismatch;
console.log(JSON.stringify({
  passed, width: decoded.width, height: decoded.height, mismatch, maxExactMismatch,
  contentPixels: contentCells, mismatchedPixels: mismatchedCells,
  pageSha256: sha256(page), emulatorShaderSha256: sha256(shader),
}, null, 2));
if (!passed) process.exitCode = 1;
