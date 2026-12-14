// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export function submitLegacyForm(page: {
  goto(address: string, options: { timeout: number }): Promise<{ ok(): boolean } | null>;
  url(): string;
  evaluate(callback: unknown, args: { endpoint: string; usernameField: string; passwordField: string }): Promise<string[][] | null>;
  context(): { request: { post(address: string, options: {
    form: Record<string, string>; headers: Record<string, string>; maxRedirects: number; timeout: number;
  }): Promise<{ ok(): boolean; status(): number; dispose(): Promise<void> }> } };
}, baseline: URL, form: { path: string; usernameField: string; passwordField: string },
username: string, password: string): Promise<void>;
