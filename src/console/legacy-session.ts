// Implements legacy session.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { agentRunName } from "../agents/crossplane.ts";
import { containedFile } from "./artifacts.ts";

const probe = z.object({
  path: z.string().max(400).regex(/^\/(?!\/)[^?#]*$/).nullable(), status: z.number().int().min(100).max(599).nullable(),
  at: z.iso.datetime().nullable(), readySelector: z.string().max(400), timeoutMarker: z.string().max(400),
  readyMatched: z.boolean(), timeoutMatched: z.boolean(),
  kind: z.literal("navigation").optional(), negativeMatched: z.array(z.string().max(200)).max(20).optional(),
  getProbe: z.object({ path: z.string().max(400).regex(/^\/(?!\/)[^?#]*$/), status: z.number().int().min(100).max(599).nullable(),
    at: z.iso.datetime() }).optional(),
  reason: z.enum(["not-probed", "page-timeout", "other-origin", "marker-missing", "probe-redirect", "probe-http",
    "probe-timeout", "probe-error", "protected-route-mismatch", "navigation-unobserved", "navigation-http", "negative-marker", "passed"]),
});
const state = z.object({ state: z.enum(["connecting", "waiting_auth", "ready", "active"]), at: z.iso.datetime(),
  probe: probe.optional(), attestation: z.object({ method: z.literal("operator-attested"), at: z.iso.datetime() }).optional() });
/** Describes legacy Sign In Evidence. */
export type LegacySignInEvidence = Pick<z.infer<typeof state>, "probe" | "attestation">;

/** Returns current Legacy Session. */
export async function currentLegacySession(root: string, attempt?: string) {
  const names = await readdir(path.join(root, "agent")).catch(() => []);
  const turn = names.filter(name => /^\d+-legacy-session$/.test(name) && (!attempt || name === attempt))
    .sort((a, b) => parseInt(b) - parseInt(a))[0];
  if (!turn) return;
  const relative = `agent/${turn}/output/legacy-session.json`;
  const [stateFile, finished] = await Promise.all([
    containedFile(root, relative), containedFile(root, `agent/${turn}/output/receipt.json`),
  ]);
  if (!stateFile || finished) return;
  const data = state.safeParse(JSON.parse(await readFile(stateFile, "utf8")));
  if (data.success) return { ...data.data, stateFile };
}

/** Returns attest Legacy Sign In. */
export async function attestLegacySignIn(id: string, session: NonNullable<Awaited<ReturnType<typeof currentLegacySession>>>) {
  if (!session.probe || !["waiting_auth", "ready"].includes(session.state)) return false;
  const attempt = path.basename(path.dirname(path.dirname(session.stateFile))).split("-")[0];
  if (!attempt || !/^\d+$/.test(attempt)) return false;
  const { requestLegacy } = await import("../engine/legacy-session.ts");
  return (await requestLegacy(agentRunName(id, attempt), "attest-sign-in")).status === 200;
}

/** Returns resume Legacy Session. */
export async function resumeLegacySession(root: string) {
  const session = await currentLegacySession(root);
  if (session?.state !== "ready") return false;
  await writeFile(path.join(path.dirname(session.stateFile), "resume-requested"), session.at);
  return true;
}

/** Returns legacy Status. */
export function legacyStatus<T extends { state: string }>(status: T | undefined, session: Awaited<ReturnType<typeof currentLegacySession>>) {
  if (session?.state === "active" && status?.state === "waiting_auth") return { ...status, state: "resuming_legacy", at: session.at };
  if (!session || session.state === "active" || (session.state === "connecting" && status?.state === "waiting_auth")) return status;
  return session;
}
