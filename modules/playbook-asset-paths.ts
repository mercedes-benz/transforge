// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { historicalFrameAttributes, movedPlaybookAssets } from "../projects/playbook-asset-aliases.ts";

const checkout = fileURLToPath(new URL("../", import.meta.url));

export function movedAsset(relative: string) {
  return movedPlaybookAssets.get(relative);
}

export function relocatedPlaybookAsset(file: string) {
  const alias = movedAsset(path.relative(checkout, path.resolve(file)));
  if (alias) return path.resolve(checkout, alias);
}

export function historicalFrameAttribute(file: string, category: string) {
  const relative = path.relative(checkout, path.resolve(file));
  return historicalFrameAttributes.get(`${relative}:${category}`);
}

export async function readPlaybookAsset(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    const alias = relocatedPlaybookAsset(file);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !alias) throw error;
    if (await realpath(alias) !== alias) throw new Error("Invalid migrated playbook asset path.", { cause: error });
    return readFile(alias, "utf8");
  }
}
