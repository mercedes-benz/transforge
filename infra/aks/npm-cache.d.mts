// Types the offline cache provisioner for TypeScript callers.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Rejects lockfiles with missing integrity or unapproved tarball locations. */
export function checkLockfile(lock: unknown): void;

type Install = (file: string, args: string[], options: { cwd: string; stdio: ["ignore", "inherit", "inherit"] }) => unknown;

/** Warms or proves a cache using exact source manifests. */
export function useCache(mode: "warm" | "prove", source: string, cache: string, hashes: readonly string[], install?: Install): void;
