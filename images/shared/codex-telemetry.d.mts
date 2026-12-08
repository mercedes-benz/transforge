// Declares types for Codex run telemetry.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Returns codex Step Limit. */
export function codexStepLimit(label: string): number;

/** Returns codex Telemetry. */
export function codexTelemetry(lines: Iterable<string>): (
  { kind: "request"; input: number; cached: number; output: number; reasoning: number } |
  { kind: "tool"; tool: string }
)[];
