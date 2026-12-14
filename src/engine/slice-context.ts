// Implements scoped per-slice context: an OpenAPI fragment with only the routes a slice owns or calls.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ReceiptAsset } from "../agents/assets.ts";
import { legacyPromptFragment } from "./legacy-prompt-fragments.ts";
import type { LegacySlice } from "./legacy-slices.ts";

type Role = "owns" | "calls";
type Api = { file: string; exportName: string; route: string };

/** The entry points record routes but no HTTP method, so path items carry only the recorded client binding. */
export function sliceOpenApi(work: LegacySlice["input"]["work"]) {
  const routes = new Map<string, { role: Role; api: Api }>();
  const add = (api: Api, role: Role) => { if (!routes.has(api.route) || role === "owns") routes.set(api.route, { role, api }); };
  for (const { entryPoint } of work) {
    if (!entryPoint) continue;
    if ("api" in entryPoint) add(entryPoint.api, "owns");
    else for (const api of entryPoint.requiredApi) add(api, "calls");
  }
  if (!routes.size) return;
  return { openapi: "3.1.0", info: { title: "HTTP routes of this slice", version: "1" },
    paths: Object.fromEntries([...routes].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([route, { role, api }]) =>
      [route, { "x-tf4-role": role, "x-tf4-client": { file: api.file, exportName: api.exportName } }])) };
}

/** Writes contract/openapi.json for the slice and returns the prompt addition ("" when the slice has no routes). */
export async function sliceApiInstructions(input: string, work: LegacySlice["input"]["work"], assets?: ReceiptAsset[]) {
  const document = sliceOpenApi(work);
  if (!document) return "";
  await mkdir(path.join(input, "contract"), { recursive: true });
  await writeFile(path.join(input, "contract", "openapi.json"), JSON.stringify(document));
  return "\n" + await legacyPromptFragment("legacy-slice-openapi-v2", assets);
}
