// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readdir } from "node:fs/promises";

const internalAliases = "internal-twin-asset-aliases.ts";
const hasInternalAliases = (await readdir(new URL(".", import.meta.url), { withFileTypes: true }))
  .some(file => file.isFile() && file.name === internalAliases);
const internal = hasInternalAliases
  ? (await import(new URL(internalAliases, import.meta.url).href) as {
    twinAssetAliases: ReadonlyArray<readonly [string, string]>;
    frameAttributes: ReadonlyArray<readonly [string, string]>;
  })
  : undefined;

export const movedPlaybookAssets: ReadonlyMap<string, string> = new Map(internal?.twinAssetAliases);
export const historicalFrameAttributes: ReadonlyMap<string, string> = new Map(internal?.frameAttributes);
