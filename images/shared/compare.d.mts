// Declares types for parity comparison.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { PNG } from "pngjs";
/** Describes comparison. */
export interface Comparison { mismatch: number; contentCells: number; mismatchedCells: number; ref: PNG; game: PNG; diff: PNG }
/** Compare Images. */
export function compareImages(ref: PNG, game: PNG, tolerance?: number, blackLimit?: number): Comparison;
/** Compare Native Pixels. */
export function compareNativePixels(ref: PNG, game: PNG): Comparison;
/** Normalize Images. */
export function normalizeImages(ref: PNG, game: PNG, grid: { width: number; height: number }): [PNG, PNG];
/** Read Pinned Reference. */
export function readPinnedReference(dir: string, spec: { file: string; sha256: string }): PNG;
