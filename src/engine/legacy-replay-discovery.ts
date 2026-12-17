// Implements legacy replay discovery.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { screenPath } from "../project/parity-schema.ts";
import { writeJson } from "./fsutil.ts";
import type { legacyReplayDraft } from "./legacy-replay-draft.ts";
import { requestLegacy, waitForLegacySignIn } from "./legacy-session.ts";

type Draft = Awaited<ReturnType<typeof legacyReplayDraft>>;
const anchor = z.string().regex(/^#[A-Za-z][A-Za-z0-9_-]{0,79}$/);
const response = z.strictObject({ pages: z.array(z.strictObject({
  method: z.enum(["GET", "POST"]), path: screenPath, links: z.array(screenPath).max(2000), anchors: z.array(anchor).max(2000),
})).max(2000) });

/** Bind Replay Discovery. */
export function bindReplayDiscovery(draft: Draft, allowlist: readonly string[], input: unknown) {
  const allowed = new Set(allowlist);
  const { pages } = response.parse(input);
  if (new Set(pages.map(page => page.path)).size !== pages.length ||
      pages.some(page => !allowed.has(page.path) || page.links.some(link => !allowed.has(link))))
    throw new Error("Discovery returned an unapproved path.");
  const byPath = new Map(draft.actions.flatMap(action => action.proposedDiscoveryPaths.map(path => [path, action] as const)));
  const candidates = pages.flatMap(page => {
    if (page.method !== "GET") return [];
    const action = byPath.get(page.path);
    if (!action) return [];
    return draft.screens.filter(screen => action.forwardScreenIds.includes(screen.id)).flatMap(screen => {
      const anchors = screen.staticAnchors.filter(anchor => page.anchors.includes(anchor));
      return anchors.length ? [{ actionId: action.id, screenId: screen.id, method: page.method, path: page.path, anchors }] : [];
    });
  });
  const payload = { version: 1 as const, draftSha256: draft.sha256, pages, candidates };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}

/** Record Replay Discovery. */
export async function recordReplayDiscovery(runDir: string, session: string, draft: Draft, allowlist: readonly string[], pageLimit?: number) {
  const selectors = [...new Set(draft.screens.flatMap(screen => screen.staticAnchors))].sort().slice(0, 2000);
  for (let attempt = 0; attempt < 8; attempt++) {
    const result = await requestLegacy(session, "discover", { selectors, paths: [...allowlist], pageLimit });
    if (result.status === 200) {
      const observation = bindReplayDiscovery(draft, allowlist, result.evidence);
      await writeJson(path.join(runDir, "inventory", "replay-discovery.json"), observation);
      return observation;
    }
    if (result.status === 401) await waitForLegacySignIn(runDir, session);
    else if (result.status === 409) await delay(350);
    else break;
  }
  throw new Error("The authenticated legacy browser did not complete read-only replay discovery.");
}
