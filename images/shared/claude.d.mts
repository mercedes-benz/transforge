// Declares types for Claude runner integration.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { ChildProcessByStdio, SpawnOptionsWithStdioTuple } from "node:child_process";
import type { Readable, Writable } from "node:stream";

/** Describes claude Launcher. */
export type ClaudeLauncher = (command: string, args: string[],
  options: SpawnOptionsWithStdioTuple<"pipe", "pipe", "ignore">) => ChildProcessByStdio<Writable, Readable, null>;

/** Run Claude. */
export function runClaude(options: { prompt: string; key?: string; model?: string; workspace: string; budget: number;
  startedAt: string; launch?: ClaudeLauncher }): Promise<{ status: string; summary: string;
  receipt: { runtime: string; model: string; usage: { input: number; cached: number; output: number };
    startedAt: string; finishedAt: string } }>;
