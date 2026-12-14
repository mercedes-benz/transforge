// Implements verifier config.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { pinnedImage } from "../checks/verify-kind.ts";
import { verifyBuilderSettings } from "../checks/verify-image-builder.ts";

const plainUrl = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = new URL(value);
  return !(url.username || url.password || url.search || url.hash);
});
const configSchema = verifyBuilderSettings.safeExtend({
  nugetMirror: plainUrl.optional(),
  cluster: z.literal("kind-tf4-verify"),
  browser: pinnedImage, postgres: pinnedImage, flyway: pinnedImage,
  mavenMirror: z.url({ protocol: /^https?$/ }).refine(value => {
    const url = new URL(value);
    return !(url.username || url.password || url.search || url.hash);
  }),
  seedDirectory: z.string().min(1).refine(path.isAbsolute),
  snapshot: z.strictObject({
    namespace: z.string().regex(/^tf4-snapshot-[a-z0-9](?:[a-z0-9-]{0,47}[a-z0-9])?$/),
    endpoint: z.ipv4(),
    port: z.number().int().min(1).max(65535).default(5432),
  }).optional(),
});

/** Load Console Verifier. */
export async function loadConsoleVerifier(runsRoot: string) {
  try {
    return configSchema.parse(JSON.parse(await readFile(path.join(runsRoot, "console-verifier.json"), "utf8")));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
    throw new Error("Invalid Console verifier configuration.", { cause: error });
  }
}

/** Describes console Verifier. */
export type ConsoleVerifier = z.infer<typeof configSchema>;
