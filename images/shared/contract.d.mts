// Declares types for agent contracts.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Select Model. */
export function selectModel(slot?: "primary" | "secondary", env?: Record<string, string | undefined>): string | undefined;
/** Returns usage From Events. */
export function usageFromEvents(lines: string[]): { input: number; cached: number; output: number };
