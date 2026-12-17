// Classifies and sanitizes live parity failures so operators and repair turns can see why parity failed.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { ParityDiff } from "./parity-diff.ts";

/** Describes why independent runtime evidence could not be established. */
export type ParityFailure = { kind: "mismatch" | "unavailable"; message: string; diff?: ParityDiff };

/** Reports that the target's own evidence differs from the legacy application's. */
export class ParityMismatchError extends Error {
  constructor(message: string, readonly diff?: ParityDiff, readonly diffs?: ParityDiff[], readonly failedScreens?: string[]) {
    super(message);
    this.name = "ParityMismatchError";
  }
}

/** Removes control characters, userinfo, encoded payloads and excess length from diagnostic text. */
export function sanitizeParityMessage(text: string) {
  return text
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1")
    .replace(/data:[a-z0-9.+/-]*;base64,[A-Za-z0-9+/=_-]*/gi, "[omitted]")
    .replace(/[A-Za-z0-9+/=_-]{80,}/g, "[omitted]")
    .trim().slice(0, 2000);
}

const streamText = (value: unknown) => Buffer.isBuffer(value) ? value.toString("utf8") : typeof value === "string" ? value : "";
const targetRendering = new RegExp(["Action did not render at its reviewed URL\\.", "Action response unavailable\\.",
  "Action displayed data unavailable\\.", "Screen output not visible\\.", "Navigation to the reviewed path returned HTTP \\d+",
  "The reviewed path is outside the candidate origin\\.", "locator\\.\\w+: Timeout", "waiting for (?:locator|selector)"].join("|"), "i");

/** Reads the reason the in-pod browser program reported on stdout, if any. */
export function captureReason(error: unknown) {
  for (const line of streamText((error as { stdout?: unknown } | undefined)?.stdout).split("\n").reverse()) {
    try {
      const { captureError } = JSON.parse(line) as { captureError?: unknown };
      if (typeof captureError === "string") return sanitizeParityMessage(captureError).slice(0, 300);
    } catch { /* not a JSON line */ }
  }
}

/** Describes an exec failure without echoing the command line. */
function failureReason(error: unknown) {
  const reported = captureReason(error);
  if (reported) return reported;
  const stderr = streamText((error as { stderr?: unknown } | undefined)?.stderr).trim();
  if (stderr) return sanitizeParityMessage(stderr);
  const message = error instanceof Error ? error.message : "Runtime evidence collection failed.";
  return sanitizeParityMessage(message.startsWith("Command failed:") ? message.replace(/ -e [\s\S]*$/, "") : message);
}

/** Classifies a target-side browser failure; reviewed-path rendering problems are mismatches. */
export function targetCaptureFailure(error: unknown, subject: string) {
  const reason = captureReason(error);
  if (reason !== undefined && targetRendering.test(reason)) return new ParityMismatchError(`The target did not render ${subject}: ${reason}`);
  return error;
}

/** Classifies a collection error; only comparison failures are mismatches. */
export function parityFailure(error: unknown): ParityFailure {
  return error instanceof ParityMismatchError ?
    { kind: "mismatch", message: sanitizeParityMessage(error.message), ...(error.diff && { diff: error.diff }) } :
    { kind: "unavailable", message: failureReason(error) };
}

/** Returns a bounded, sanitized excerpt of a compared value. */
export const parityExcerpt = (value: unknown) => sanitizeParityMessage(typeof value === "string" ? value : JSON.stringify(value) ?? "").slice(0, 200);
