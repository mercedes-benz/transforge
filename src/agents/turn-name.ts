// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";

/** Turn numbers are shared by every runner of a run directory, so agent and browser blocks never reuse an AgentRun name. */
export function nextTurnNumber(agentDir: string, last: number) {
  const used = existsSync(agentDir) ? readdirSync(agentDir).map(entry => Number(/^(\d+)-/.exec(entry)?.[1] ?? 0)) : [];
  return Math.max(last, ...used) + 1;
}

/** Returns agent Run Name. */
export function agentRunName(runId: string, turn: string) {
  const safe = `tf4-${runId}-${turn}`.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-");
  if (safe.length <= 40) return safe;
  const hash = createHash("sha256").update(runId).digest("hex").slice(0, 10);
  return `${safe.slice(0, 28 - turn.length).replace(/-+$/, "")}-${hash}-${turn}`;
}
