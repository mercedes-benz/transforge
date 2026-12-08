// Declares types for legacy discovery.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Page = {
  evaluate(callback: unknown, input: { address: string; origin: string }): Promise<{ authRequired?: boolean; html?: string }>;
};
/** Discover Legacy. */
export function discoverLegacy(page: Page, baseline: string, readOnlyPaths: readonly string[], marker: string, selectors: readonly string[], pageLimit?: number):
  Promise<{ authRequired: true } | { pages: { method: "GET"; path: string; links: string[]; anchors: string[] }[] }>;
