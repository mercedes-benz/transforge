// Implements replay setting.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import type { RuntimeReplayVerifier } from "../checks/verify-runtime-replay.ts";
import { pinnedImage } from "../checks/verify-kind.ts";
import { runModes } from "../engine/run-options.ts";

const workflowInput = z.tuple([z.object({ options: z.object({ modes: runModes }) })]);
const verifierImages = [
  "TF4_VERIFY_BUILDER_IMAGE", "TF4_VERIFY_PACKAGER_IMAGE", "TF4_VERIFY_POSTGRES_IMAGE",
  "TF4_VERIFY_FLYWAY_IMAGE", "TF4_VERIFY_BROWSER_IMAGE",
];

/** Returns replay Configuration. */
export function replayConfiguration(env: Record<string, string | undefined>) {
  const missing = verifierImages.filter(name => !pinnedImage.safeParse(env[name]).success);
  if (!z.url().safeParse(env.TF4_VERIFY_MAVEN_MIRROR).success) missing.push("TF4_VERIFY_MAVEN_MIRROR");
  if (env.TF4_VERIFY_DOTNET_BUILDER_IMAGE !== undefined && !pinnedImage.safeParse(env.TF4_VERIFY_DOTNET_BUILDER_IMAGE).success)
    missing.push("TF4_VERIFY_DOTNET_BUILDER_IMAGE");
  if (env.TF4_VERIFY_NUGET_MIRROR !== undefined && !z.url().safeParse(env.TF4_VERIFY_NUGET_MIRROR).success) missing.push("TF4_VERIFY_NUGET_MIRROR");
  return { configured: !missing.length, missing };
}

/** With Replay Setting. */
export function withReplaySetting(verify: RuntimeReplayVerifier, readInput: (runId: string) => Promise<unknown>): RuntimeReplayVerifier {
  return async (candidate, replay) => {
    const input = workflowInput.safeParse(await readInput(candidate.runId));
    const modes = input.success ? input.data[0].options.modes : undefined;
    if (!modes || (!modes.strictTwinParity && !modes.liveReplay)) return { passed: false, observations: [] };
    return verify(candidate, replay);
  };
}
