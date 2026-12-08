// Declares types for high-resolution graphics decoding.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Returns unpack Hgr Page. */
export function unpackHgrPage(page: Uint8Array): Uint8Array;
/** Decode Hgr. */
export function decodeHgr(raster: Uint8Array, stride?: number, originX?: number): { width: number; height: number; data: Uint8ClampedArray };
/** Decode to two RGB samples per HGR bit and two output lines per raster row. */
export function decodeHgrNtsc(raster: Uint8Array, stride?: number, originX?: number): { width: number; height: number; data: Uint8ClampedArray };
