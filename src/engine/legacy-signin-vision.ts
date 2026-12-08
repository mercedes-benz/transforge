// Implements legacy signin vision.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CrossplaneRunner } from "../agents/crossplane.ts";
import { containedFile } from "../console/artifacts.ts";
import type { LegacySignInEvidence } from "../console/legacy-session.ts";
import { writeJson } from "./fsutil.ts";

const model = "gpt-6-luna";
const runtime = "signin-vision";
const snapshot = z.strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/), navigationAt: z.iso.datetime() });
const modelVerdict = z.discriminatedUnion("classification", [
  z.strictObject({ classification: z.literal("signed_in"), reason: z.literal("authenticated_layout") }),
  z.strictObject({ classification: z.literal("login"), reason: z.literal("login_controls") }),
  z.strictObject({ classification: z.literal("timeout"), reason: z.literal("session_expired_notice") }),
  z.strictObject({ classification: z.literal("error"), reason: z.literal("error_or_unrecognized") }),
]);

/** Returns vision Agreement. */
export function visionAgreement(verdict: z.infer<typeof modelVerdict>, navigationAt: string, probe: LegacySignInEvidence["probe"]) {
  return verdict.classification === "signed_in" && probe?.kind === "navigation" && probe.at === navigationAt &&
    probe.reason === "passed" && probe.readyMatched && !probe.timeoutMatched && !probe.negativeMatched?.length &&
    probe.status !== null && probe.status >= 200 && probe.status < 300 ? "corroborated" : "not-corroborated";
}

/** Record Sign In Vision. */
export async function recordSignInVision(runsRoot: string, runDir: string, turn: string,
  requestSnapshot: () => Promise<{ status: number; evidence: unknown }>,
  currentProbe: () => Promise<LegacySignInEvidence["probe"]>) {
  const image = `agent/${turn}/output/legacy-signin-vision.png`;
  const receipt = `agent/${turn}/output/legacy-signin-vision.json`;
  let staging: string | undefined;
  try {
    const response = await requestSnapshot();
    if (response.status !== 200) throw new Error();
    const { sha256, navigationAt } = snapshot.parse(response.evidence);
    const file = await containedFile(runDir, image);
    if (!file) throw new Error();
    const bytes = await readFile(file);
    if (bytes.length > 524288 || createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error();
    staging = await mkdtemp(path.join(runDir, ".signin-vision-"));
    const staged = path.join(staging, "signin.png");
    await writeFile(staged, bytes, { mode: 0o644 });
    const runner = new CrossplaneRunner({ runsRoot, runDir, runtime, images: { [runtime]: "tf4/agent-signin-vision:0.1.0" }, timeoutSeconds: 45 });
    const { result, outputDir } = await runner.execute({ runtime, label: "legacy-signin-vision", task: {}, prompt: "",
      budget: 4096, copies: { "signin.png": staged } });
    if (result.status !== "completed") throw new Error();
    const verdict = modelVerdict.parse(JSON.parse(await readFile(path.join(outputDir, "classification.json"), "utf8")));
    const agreement = visionAgreement(verdict, navigationAt, await currentProbe());
    await writeJson(path.join(runDir, receipt), { model, image, sha256, navigationAt, ...verdict, agreement, at: new Date().toISOString() });
    return agreement;
  } catch {
    await writeJson(path.join(runDir, receipt), { model, agreement: "unavailable", at: new Date().toISOString() });
    return "unavailable";
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}
