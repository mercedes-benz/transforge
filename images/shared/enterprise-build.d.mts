// Declares types for enterprise builds.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Returns dependency Names. */
export function dependencyNames(maven: unknown, npm: unknown): string[];
/** Returns dependency names from NuGet and npm dependency trees. */
export function dotnetDependencyNames(nuget: unknown, npm: unknown): string[];
/** Returns maven Mirror Settings. */
export function mavenMirrorSettings(url: unknown, offline?: boolean): string;
/** Returns offline Maven Miss. */
export function offlineMavenMiss(log: string): string | undefined;
