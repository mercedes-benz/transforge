// Declares types for legacy replay networking.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Request = { address: string; method: string; type: string; body?: Buffer; contentType?: string; frame?: object };
type Mutation = { address: string; method: string; bodySha256: string; contentType: string };
/** Returns replay Network Policy. */
export function replayNetworkPolicy(origin: string, options: { paths: string[]; mutation?: Mutation }): {
  allow(request: Request): boolean;
  block(address: string): void;
  blocked(): string[];
  mutationDispatched(): boolean;
  markDocumentRedirect(): void;
  documentRedirect(): boolean;
};
/** Returns crawl Click Network Policy. */
export function crawlClickNetworkPolicy(origin: string, page: { mainFrame(): object }, address?: string,
  method?: "GET" | "POST", fields?: Record<string, string | null>): ReturnType<typeof replayNetworkPolicy>;
