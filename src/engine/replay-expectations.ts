// Gives generation slices the reviewed target-side expectations of the frozen replay manifest.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { ReceiptAsset } from "../agents/assets.ts";
import { readReplayApproval } from "./legacy-replay-review.ts";
import { legacyPromptFragment } from "./legacy-prompt-fragments.ts";

type Manifest = NonNullable<Awaited<ReturnType<typeof readReplayApproval>>>;

/** Selects the reviewed screens and actions that concern a slice's units; manifest ids equal contract unit ids. */
export function replayExpectations(manifest: Pick<Manifest, "screenMappings" | "actionMappings">, unitIds: ReadonlySet<string>) {
  const actionScreens = new Set(manifest.actionMappings.filter(row => unitIds.has(row.actionId)).map(row => row.screenId));
  const screens = manifest.screenMappings.filter(row => unitIds.has(row.screenId) || actionScreens.has(row.screenId))
    .map(row => ({ screenId: row.screenId, targetPath: row.targetPath, readSelector: row.selector }));
  const shown = new Set(screens.map(row => row.screenId));
  const actions = manifest.actionMappings.filter(row => unitIds.has(row.actionId) || shown.has(row.screenId))
    .map(row => ({ actionId: row.actionId, screenId: row.screenId, targetPath: row.targetPath, anchorSelector: row.targetAnchor,
      messagesSelector: row.targetMessages, apiRoute: row.targetApiRoute }));
  return screens.length || actions.length ? { version: 1 as const, screens, actions } : undefined;
}

/** Writes contract/replay-expectations.json for a slice when a frozen manifest covers it; returns the prompt addition. */
export async function replayExpectationInstructions(runDir: string, input: string, unitIds: readonly string[], assets?: ReceiptAsset[]) {
  const manifest = await readReplayApproval(runDir, path.basename(runDir)).catch(() => undefined);
  const expectations = manifest && replayExpectations(manifest, new Set(unitIds));
  if (!expectations) return "";
  await writeFile(path.join(input, "contract", "replay-expectations.json"), JSON.stringify(expectations));
  return "\n" + await legacyPromptFragment("legacy-replay-expectations-v2", assets);
}
