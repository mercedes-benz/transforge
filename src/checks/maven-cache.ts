// Implements maven cache.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const segment = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
const stackGroup = /^(?:org\.(?:springframework|postgresql|flywaydb|apache|slf4j|yaml|junit|mockito|tomcat)|software\.amazon|com\.(?:fasterxml|nimbusds|zaxxer|google\.guava)|ch\.qos|io\.(?:netty|micrometer)|jakarta\.|javax\.|commons-)/;

export function catalogSpringBootVersions(catalog: string) {
  const entries = catalog.split("\n");
  const releases = (artifact: string, pomOnly: boolean) => {
    const prefix = `org.springframework.boot:spring-boot-${artifact}: `;
    return (entries.find(entry => entry.startsWith(prefix))?.slice(prefix.length) ?? "").split(", ")
      .map(value => pomOnly ? value.replace(/ \(POM only\)$/, "") : value)
      .filter(value => /^\d+\.\d+\.\d+$/.test(value));
  };
  const plugins = new Set(releases("maven-plugin", false));
  return releases("starter-parent", true).filter(version => plugins.has(version));
}

/** Returns cached Maven Versions. */
export async function cachedMavenVersions(root: string, group: string, artifact: string) {
  if (!group.split(".").every(part => segment.test(part)) || !segment.test(artifact)) return [];
  const directory = join(root, ...group.split("."), artifact);
  const versions = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return (await Promise.all(versions.filter(item => item.isDirectory() && segment.test(item.name)).map(async item => {
    const files = await readdir(join(directory, item.name), { withFileTypes: true });
    const prefix = `${artifact}-${item.name}`;
    return files.some(file => file.isFile() && file.name === prefix + ".pom") ?
      { version: item.name, jar: files.some(file => file.isFile() && file.name === prefix + ".jar") } : undefined;
  }))).flatMap(item => item ? [item] : []).sort((a, b) => a.version.localeCompare(b.version));
}

/** Returns maven Cache Catalog. */
export async function mavenCacheCatalog(root: string) {
  const coordinates = new Set<string>();
  async function walk(parts: string[]) {
    const entries = await readdir(join(root, ...parts), { withFileTypes: true });
    const artifact = parts.at(-2);
    if (parts.length > 2 && entries.some(entry => entry.isFile() && entry.name === `${artifact}-${parts.at(-1)}.pom`)) {
      const group = parts.slice(0, -2).join(".");
      if (stackGroup.test(group)) coordinates.add(`${group}:${artifact}`);
      return;
    }
    for (const entry of entries) if (entry.isDirectory() && segment.test(entry.name) && parts.length < 12)
      await walk([...parts, entry.name]);
  }
  await walk([]);
  if (!coordinates.size) throw new Error("The Maven offline dependency catalog is empty.");
  return (await Promise.all([...coordinates].sort().map(async key => {
    const [group, artifact] = key.split(":") as [string, string];
    const versions = await cachedMavenVersions(root, group, artifact);
    return `${key}: ${versions.map(item => item.version + (item.jar ? "" : " (POM only)")).join(", ")}`;
  }))).join("\n");
}
