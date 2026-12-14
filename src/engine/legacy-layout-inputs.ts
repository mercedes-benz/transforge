// Mounts captured legacy layout context into generation and repair turn inputs.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ReceiptAsset } from "../agents/assets.ts";
import { legacyPromptFragment } from "./legacy-prompt-fragments.ts";
import { copyWorkspaceInputs } from "./legacy-slice-workspace.ts";
import { readReplayApproval } from "./legacy-replay-review.ts";
import { replayExpectations } from "./replay-expectations.ts";
import { templateClosure } from "./legacy-template-closure.ts";

const index = z.object({
  layoutContext: z.object({ templateRoot: z.string(), templateExtension: z.string(), nameSeparator: z.string(), references: z.array(z.string()) }).optional(),
  screens: z.record(z.string(), z.union([z.object({ dir: z.string().regex(/^[a-f0-9]{16}$/), targetPath: z.string(), readSelector: z.string() }),
    z.object({ unavailable: z.string() })])),
});
const readIndex = (runDir: string) => readFile(path.join(runDir, "inventory", "legacy-ui", "index.json"), "utf8")
  .then(text => index.parse(JSON.parse(text)), () => undefined);

async function mount(runDir: string, input: string, dirs: Iterable<string>) {
  const unique = [...new Set(dirs)];
  for (const dir of unique) await cp(path.join(runDir, "inventory", "legacy-ui", dir), path.join(input, "contract", "legacy-ui", dir), { recursive: true });
  return unique.length;
}

/** Mounts the legacy layout of the slice's screens and their template closure; returns the prompt addition. */
export async function sliceLayoutInstructions(runDir: string, input: string, work: { unit: { id: string }; context: { path: string }[] }[],
  assets?: ReceiptAsset[]) {
  const layouts = await readIndex(runDir);
  const manifest = layouts && await readReplayApproval(runDir, path.basename(runDir)).catch(() => undefined);
  const expected = manifest && replayExpectations(manifest, new Set(work.map(packet => packet.unit.id)));
  if (!layouts || !expected) return "";
  const entries = expected.screens.flatMap(screen => { const entry = layouts.screens[screen.screenId]; return entry && "dir" in entry ? [entry] : []; });
  if (!entries.length) return "";
  await mount(runDir, input, entries.map(entry => entry.dir));
  await writeFile(path.join(input, "contract", "legacy-ui", "index.json"), JSON.stringify(Object.fromEntries(expected.screens.flatMap(screen => {
    const entry = layouts.screens[screen.screenId];
    return entry && "dir" in entry ? [[screen.screenId, entry]] : [];
  }))));
  if (layouts.layoutContext) {
    const screenIds = new Set(expected.screens.map(screen => screen.screenId));
    const starts = work.filter(packet => screenIds.has(packet.unit.id)).flatMap(packet => packet.context.map(citation => citation.path));
    const closure = await templateClosure(path.join(runDir, "source"), starts, layouts.layoutContext);
    await mkdir(path.join(input, "legacy"), { recursive: true });
    await copyWorkspaceInputs(path.join(runDir, "source"), path.join(input, "legacy"), new Set(closure));
  }
  return "\n" + await legacyPromptFragment("legacy-layout-context-v2", assets);
}

/** Mounts the layout directories named by runtime parity diagnostics into a repair turn's input. */
export async function repairLayoutInstructions(runDir: string, input: string, diagnostics: readonly { message: string }[], assets?: ReceiptAsset[]) {
  const dirs = diagnostics.flatMap(row => [...row.message.matchAll(/legacy-ui\/([a-f0-9]{16})\//g)].map(match => match[1]!));
  const layouts = dirs.length ? await readIndex(runDir) : undefined;
  const known = new Set(Object.values(layouts?.screens ?? {}).flatMap(entry => "dir" in entry ? [entry.dir] : []));
  const present = dirs.filter(dir => known.has(dir));
  if (!present.length) return "";
  await mount(runDir, input, present);
  return "\n" + await legacyPromptFragment("legacy-layout-context-v2", assets);
}
