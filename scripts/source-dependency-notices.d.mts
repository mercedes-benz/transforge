// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export const playbookLock: string;
export function sourceDependencyNotices(
  root: string,
  installed: { id: string; copyright: string[] }[],
  evidence?: {
    goInputs: Record<string, string>;
    goEvidence: [id: string, declared: string, linked: boolean, copyright: string[]][];
    npmEvidence: Record<string, string[]>;
  },
): { id: string; declared: string; scopes: string[]; copyright: string[] }[];
