// Declares the context manifest helpers.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export const contextManifestName: string;
export const maxContextFiles: number;
export const maxContextBytes: number;
/** The manifest text and the digest of its exact bytes. */
export function contextManifest(inputDir: string): { text: string; sha256: string };
/** An empty expected digest disables the check; otherwise the directory must match the manifest exactly. */
export function verifyContextManifest(inputDir: string, expectedSha256: string): void;
export function enforceContextManifest(runtime: string, options?: {
  env?: Record<string, string | undefined>; inputDir?: string; outputDir?: string; model?: () => string | undefined; exit?: (code: number) => never | void;
}): void;
