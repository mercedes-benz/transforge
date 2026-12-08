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

/** Returns dependency Names. */
export function dependencyNames(maven, npm) {
  if (typeof maven?.artifactId !== "string" || typeof npm?.name !== "string" || npm.problems?.length)
    throw new Error("Missing dependency trees.");
  const found = new Set();
  function add(value) {
    if (typeof value !== "string" || !/^[\w.@/:-]{1,240}$/.test(value) || found.size >= 20_000)
      throw new Error("Malformed dependency name.");
    found.add(value.toLowerCase());
  }
  function java(node, depth) {
    if (depth > 100 || typeof node?.groupId !== "string") throw new Error("Malformed Maven tree.");
    add(node.groupId);
    add(node.artifactId);
    if (typeof node.version === "string") add(`${node.groupId}:${node.artifactId}:${node.version}`);
    for (const child of node.children ?? []) java(child, depth + 1);
  }
  function js(node, depth) {
    if (depth > 100 || !node || node.missing || node.invalid || node.extraneous) throw new Error("Malformed npm tree.");
    for (const [name, child] of Object.entries(node.dependencies ?? {})) {
      add(name);
      if (child.name) add(child.name);
      js(child, depth + 1);
    }
  }
  for (const child of maven.children ?? []) java(child, 1);
  js(npm, 0);
  return [...found].sort();
}

/** Returns offline Maven Miss. */
export function offlineMavenMiss(log) {
  return /^\[ERROR\][ \t]+Cannot access [\w.-]+ \([^\r\n]*\) in offline mode and the artifact ([\w.-]+:[\w.-]+:[\w.-]+(?::[\w.-]+){1,2}) has not been downloaded from it before\./m.exec(log)?.[1];
}
