// Types the offline cache provisioner for TypeScript callers.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Rejects lockfiles with missing integrity or unapproved tarball locations. */
export function checkLockfile(lock: unknown): void;

type Install = (file: string, args: string[], options: { cwd: string; stdio: ["ignore", "inherit", "inherit"]; env?: NodeJS.ProcessEnv }) => unknown;

type Platform = { os: string; cpu: string; libc?: string; node: string };
type Lock = { packages: Record<string, { version?: string; link?: boolean; optional?: boolean; os?: string[]; cpu?: string[]; libc?: string[]; engines?: { node?: string } }> };

/** Returns whether an engines.node range admits the running Node; unreadable ranges count as admitted. */
export function nodeAdmitted(range: unknown, node?: string): boolean;

/** Lists lockfile packages that apply to the platform but are not installed under the root, as name@version. */
export function missingPlatformPackages(lock: Lock, root: string, platform?: Platform, installed?: (folder: string) => boolean): string[];

/** Warms or proves a cache using exact source manifests, then requires every platform package to be installed. */
export function useCache(mode: "warm" | "prove", source: string, cache: string, hashes: readonly string[], install?: Install,
  platform?: Platform, installed?: (folder: string) => boolean): void;
