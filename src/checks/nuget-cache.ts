// Lists the packages available in a hierarchical offline NuGet feed.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readdir } from "node:fs/promises";
import path from "node:path";

const packageId = /^[a-z0-9][a-z0-9_.-]{0,127}$/;
const packageVersion = /^\d+(?:\.\d+){1,3}(?:-[a-z0-9.-]+)?(?:\+[a-z0-9.-]+)?$/;

/** Returns restorable versions per package id from an expanded feed (`<id>/<version>/` with the nupkg, its sha512 and the nuspec, the layout of a restored NuGet global-packages folder). */
export async function nugetCacheVersions(feed: string) {
  const packages = new Map<string, string[]>();
  try {
    for (const id of await readdir(feed, { withFileTypes: true })) {
      if (!id.isDirectory() || !packageId.test(id.name)) continue;
      const versions: string[] = [];
      for (const version of await readdir(path.join(feed, id.name), { withFileTypes: true })) {
        if (!version.isDirectory() || !packageVersion.test(version.name)) continue;
        const files = await readdir(path.join(feed, id.name, version.name));
        if ([`${id.name}.${version.name}.nupkg`, `${id.name}.${version.name}.nupkg.sha512`, `${id.name}.nuspec`].every(name => files.includes(name)))
          versions.push(version.name);
      }
      if (versions.length) packages.set(id.name, versions.sort());
    }
  } catch { throw new Error("The NuGet offline package feed could not be read."); }
  return packages;
}

/** Returns the prompt catalog: one `id: version, version` line per cached package. */
export async function nugetCacheCatalog(feed: string) {
  const packages = await nugetCacheVersions(feed);
  return [...packages].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([id, versions]) => `${id}: ${versions.join(", ")}`).join("\n");
}
