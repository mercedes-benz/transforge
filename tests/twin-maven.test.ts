// Tests twin maven.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { mavenCache, mirrorSettings, retryMaven } from "../src/engine/twin-maven.ts";
import { tempDir } from "./helpers.ts";

test("Maven cache seeds artifacts, not symlinks or failed downloads, and persists between runs", async () => {
  const root = tempDir("maven");
  const seed = path.join(root, "local-repository");
  const cacheRoot = path.join(root, "cache");
  await mkdir(seed);
  await writeFile(path.join(seed, "dep.pom"), "original");
  await writeFile(path.join(seed, "missing.pom.lastUpdated"), "failure");
  await symlink(path.join(seed, "dep.pom"), path.join(seed, "linked.pom"));
  const [first, second] = await Promise.all([mavenCache(cacheRoot, seed), mavenCache(cacheRoot, seed)]);
  assert.equal(first, second);
  assert.equal(await readFile(path.join(first, "dep.pom"), "utf8"), "original");
  for (const excluded of ["missing.pom.lastUpdated", "linked.pom"])
    await assert.rejects(readFile(path.join(first, excluded)), { code: "ENOENT" });
  await writeFile(path.join(first, "dep.pom"), "cached");
  assert.equal(await mavenCache(cacheRoot, seed), first);
  assert.equal(await readFile(path.join(first, "dep.pom"), "utf8"), "cached");
});

test("Maven retries transient dependency responses with backoff but not compiler failures", async () => {
  const delays: number[] = [];
  const refreshes: boolean[] = [];
  const wait = async (delay: number) => { delays.push(delay); };
  const succeeded = await retryMaven(async refresh => {
    refreshes.push(refresh);
    if (refreshes.length < 3) throw { stderr: "Could not transfer artifact example: status code: 429" };
  }, wait);
  assert.deepEqual(succeeded, { passed: true, attempts: 3 });
  assert.deepEqual(delays, [2000, 4000]);
  assert.deepEqual(refreshes, [false, true, true]);
  assert.deepEqual(await retryMaven(async () => { throw { code: 1, stdout: "[ERROR] compilation failure" }; }, wait),
    { passed: false, attempts: 1, failure: "command failed (1)" });
  assert.deepEqual(await retryMaven(async () => { throw { stdout: "Failed to transfer artifact example: status code: 503" }; }, wait),
    { passed: false, attempts: 3, failure: "dependency repository HTTP 503" });
});

test("Maven settings accept credential-free HTTPS URLs for Central only", () => {
  assert.match(mirrorSettings("https://mirror.example.test/maven"), /<mirrorOf>central<\/mirrorOf><url>https:\/\/mirror.example.test\/maven<\/url>/);
  for (const url of ["http://mirror.example.test/", "https://user@mirror.example.test/", "https://mirror.example.test/?token=test"])
    assert.throws(() => mirrorSettings(url), /credential-free HTTPS/);
  assert.match(mirrorSettings("https://repo.maven.apache.org/maven2", "central-mirror"), /<id>central-mirror<\/id>/);
  assert.throws(() => mirrorSettings("https://mirror.example.test/maven", "</id>"), /Invalid Maven mirror ID/);
});

test("Maven settings route all repositories to the local proxy by default", () => {
  assert.match(mirrorSettings("http://maven-proxy:8080/"),
    /<mirrorOf>\*<\/mirrorOf><url>http:\/\/maven-proxy:8080\/<\/url>/);
});
