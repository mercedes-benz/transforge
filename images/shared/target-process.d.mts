// Declares types for target process management.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { ChildProcess } from "node:child_process";

type Invocation = { cmd: string; args: string[] };
type Target = { build: Invocation; serve: Invocation & { port: number } };

/** Returns target Env. */
export function targetEnv(source?: NodeJS.ProcessEnv): Record<string, string>;
/** Returns target Url. */
export function targetUrl(spec: Target & { entry: string }): string;
/** Start Target. */
export function startTarget(spec: Target, options?: { cwd?: string; input?: string; salvaged?: string; stdio?: "ignore" | "inherit" }): ChildProcess;
