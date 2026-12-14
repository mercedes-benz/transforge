// Implements enterprise build.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Returns maven Mirror Settings. */
export function mavenMirrorSettings(url, offline = false) {
  if (typeof url !== "string" || url.length > 512 ||
    !/^https?:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:\/[a-zA-Z0-9._~%/-]*)?$/.test(url))
    throw new Error("Missing or invalid validator Maven mirror.");
  const id = offline ? "central-mirror" : "tf4-validator";
  return `<settings><mirrors><mirror><id>${id}</id><mirrorOf>*</mirrorOf><url>${new URL(url).href}</url></mirror></mirrors></settings>`;
}

function collector(pattern = /^[\w.@/:-]{1,240}$/) {
  const found = new Set();
  return { found, add(value) {
    if (typeof value !== "string" || !pattern.test(value) || found.size >= 20_000) throw new Error("Malformed dependency name.");
    found.add(value.toLowerCase());
  } };
}

function npmTree(npm, add) {
  function js(node, depth) {
    if (depth > 100 || !node || node.missing || node.invalid || node.extraneous) throw new Error("Malformed npm tree.");
    for (const [name, child] of Object.entries(node.dependencies ?? {})) {
      add(name);
      if (child.name) add(child.name);
      js(child, depth + 1);
    }
  }
  js(npm, 0);
}

/** Returns dependency Names. */
export function dependencyNames(maven, npm) {
  if (typeof maven?.artifactId !== "string" || typeof npm?.name !== "string" || npm.problems?.length)
    throw new Error("Missing dependency trees.");
  const { found, add } = collector();
  function java(node, depth) {
    if (depth > 100 || typeof node?.groupId !== "string") throw new Error("Malformed Maven tree.");
    add(node.groupId);
    add(node.artifactId);
    if (typeof node.version === "string") add(`${node.groupId}:${node.artifactId}:${node.version}`);
    for (const child of node.children ?? []) java(child, depth + 1);
  }
  for (const child of maven.children ?? []) java(child, 1);
  npmTree(npm, add);
  return [...found].sort();
}

/** Returns dependency names from `dotnet list package --include-transitive --format json` and `npm ls` output. */
export function dotnetDependencyNames(nuget, npm) {
  if (nuget?.version !== 1 || !Array.isArray(nuget.projects) || !nuget.projects.length || nuget.problems?.length ||
    typeof npm?.name !== "string" || npm.problems?.length) throw new Error("Missing dependency trees.");
  const { found, add } = collector();
  for (const project of nuget.projects) {
    if (project?.problems?.length || !Array.isArray(project?.frameworks)) throw new Error("Malformed NuGet tree.");
    for (const framework of project.frameworks) {
      for (const list of [framework?.topLevelPackages ?? [], framework?.transitivePackages ?? []]) {
        if (!Array.isArray(list)) throw new Error("Malformed NuGet tree.");
        for (const item of list) {
          if (typeof item?.id !== "string" || !/^[A-Za-z0-9][\w.-]{0,127}$/.test(item.id) ||
            typeof item.resolvedVersion !== "string" || !/^[\w.+-]{1,64}$/.test(item.resolvedVersion)) throw new Error("Malformed NuGet package.");
          add(item.id);
          add(`${item.id}:${item.resolvedVersion}`);
        }
      }
    }
  }
  npmTree(npm, add);
  return [...found].sort();
}

/** Returns offline Maven Miss. */
export function offlineMavenMiss(log) {
  return /^\[ERROR\][ \t]+Cannot access [\w.-]+ \([^\r\n]*\) in offline mode and the artifact ([\w.-]+:[\w.-]+:[\w.-]+(?::[\w.-]+){1,2}) has not been downloaded from it before\./m.exec(log)?.[1];
}
