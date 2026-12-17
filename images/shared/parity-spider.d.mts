// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export interface SpiderPlan { origin: string; entry: string; readOnlyPaths: string[]; pageLimit?: number }
export interface SpiderResult {
  pages: { route: string; status: number; dom?: Record<string, number>; accessibility?: Record<string, number> }[];
  har: { log: { version: string; entries: {
    request: { method: string; url: string; cookies: never[] };
    response: { status: number; headers: never[] };
    time: number;
  }[] } };
  truncated: boolean;
}

export function spiderPlan(value: unknown): Required<SpiderPlan>;
export function spider(context: {
  routeWebSocket: (...parameters: never[]) => unknown;
  route: (...parameters: never[]) => unknown;
  newPage: (...parameters: never[]) => unknown;
}, value: unknown): Promise<SpiderResult>;
