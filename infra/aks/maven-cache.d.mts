// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export function auditMavenDelta(root: string, manifest: string, manifestSha256: string, licenses: string,
  licenseSha256: string, mirror: string, request?: typeof fetch): Promise<unknown>;
export function applyMavenDelta(root: string, manifest: string, receipt: string, receiptSha256: string,
  cache: string): Promise<{ receiptSha256: string; recorded: number; added: number }>;
