// Records what each reviewed legacy screen looks like so generation and repair can reproduce it.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { screenDir } from "../checks/parity-diff.ts";
import { writeJson } from "./fsutil.ts";
import { requestLegacy } from "./legacy-session.ts";
import type { readReplayApproval } from "./legacy-replay-review.ts";
import type { LayoutContext } from "./legacy-template-closure.ts";

type Manifest = NonNullable<Awaited<ReturnType<typeof readReplayApproval>>>;
const capture = z.object({
  image: z.string().max(8_000_000), nodes: z.array(z.unknown()).max(2000),
  layout: z.object({ html: z.string().max(400_100), css: z.string().max(1_500_000) }),
});

/** Captures each reviewed screen's markup, CSS, visible nodes and screenshot; failures are recorded, never fatal. */
export async function captureLegacyLayouts(runDir: string, session: string, manifest: Pick<Manifest, "screenMappings">,
  layoutContext?: LayoutContext, request: typeof requestLegacy = requestLegacy) {
  const root = path.join(runDir, "inventory", "legacy-ui");
  const screens: Record<string, { dir: string; targetPath: string; readSelector: string } | { unavailable: string }> = {};
  for (const row of manifest.screenMappings) {
    const dir = screenDir(row.screenId);
    try {
      const result = await request(session, "replay-capture", { kind: "screen", legacyPath: row.legacyPath,
        candidatePath: row.targetPath, read: row.selector, inputs: [], layout: true });
      if (result.status !== 200) throw new Error(`the legacy session returned status ${result.status}`);
      const { image, nodes, layout } = capture.parse(result.evidence);
      await mkdir(path.join(root, dir), { recursive: true });
      await Promise.all([
        writeFile(path.join(root, dir, "page.html"), layout.html), writeFile(path.join(root, dir, "styles.css"), layout.css),
        writeFile(path.join(root, dir, "nodes.json"), JSON.stringify(nodes)), writeFile(path.join(root, dir, "screenshot.png"), Buffer.from(image, "base64")),
      ]);
      screens[row.screenId] = { dir, targetPath: row.targetPath, readSelector: row.selector };
    } catch (error) {
      screens[row.screenId] = { unavailable: error instanceof Error ? error.message.replace(/\p{Cc}+/gu, " ").slice(0, 200) : "capture failed" };
    }
  }
  await writeJson(path.join(root, "index.json"), { version: 1, ...(layoutContext && { layoutContext }), screens });
  return { captured: Object.values(screens).filter(item => "dir" in item).length, total: manifest.screenMappings.length };
}
