// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { executionPolicy } from "../../src/config/env.ts";
export function azureResponses(options: { endpoint: string; deployment: string; token: () => Promise<string>;
  policy?: ReturnType<typeof executionPolicy>; wait?: (delay: number) => Promise<unknown>;
  model?: string; bodyLimit?: number; request?: (url: string, options: RequestInit & { body: string;
    headers: Record<string, string> }) => Promise<Response> }): Promise<{ baseUrl: string; close(): void }>;
