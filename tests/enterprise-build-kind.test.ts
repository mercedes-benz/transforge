// Tests enterprise build kind.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { buildVerifierImage, verifyBuilderSettings } from "../src/checks/verify-image-builder.ts";

test("Crossplane verification kind reads Maven/npm dependency trees and builds a synthetic candidate",
  { skip: process.env.TF4_VERIFY_BUILD !== "1", timeout: 360_000 }, async (t) => {
    const build = await mkdtemp(path.resolve("runs", "enterprise-build-fixture-"));
    t.after(() => rm(build, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync("git", ["-C", build, ...args], { encoding: "utf8" }).trim();
    const backend = path.join(build, "backend");
    const web = path.join(build, "web");
    await Promise.all([mkdir(path.join(backend, "src/main/java"), { recursive: true }),
      mkdir(path.join(web, "fixture-library"), { recursive: true })]);
    const frontend = { name: "fixture-web", version: "1.0.0",
      scripts: { build: "node build.cjs" },
      dependencies: { "fixture-library": "file:fixture-library" } };
    await Promise.all([
      writeFile(path.join(backend, "pom.xml"), `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>fixture.example</groupId><artifactId>fixture-backend</artifactId><version>1.0.0</version>
  <properties><maven.compiler.source>17</maven.compiler.source><maven.compiler.target>17</maven.compiler.target></properties>
  <dependencies><dependency><groupId>org.apache.commons</groupId><artifactId>commons-lang3</artifactId><version>3.17.0</version></dependency></dependencies>
  <build><plugins>
    <plugin><artifactId>maven-resources-plugin</artifactId><version>3.3.1</version></plugin>
    <plugin><artifactId>maven-compiler-plugin</artifactId><version>3.14.1</version></plugin>
    <plugin><artifactId>maven-surefire-plugin</artifactId><version>3.5.4</version></plugin>
    <plugin><artifactId>maven-jar-plugin</artifactId><version>3.4.2</version></plugin>
  </plugins></build>
</project>`),
      writeFile(path.join(backend, "src/main/java/Fixture.java"), "class Fixture { boolean empty() { return org.apache.commons.lang3.StringUtils.isEmpty(null); } }"),
      writeFile(path.join(web, "package.json"), JSON.stringify(frontend)),
      writeFile(path.join(web, "build.cjs"), "require('fixture-library'); const fs = require('node:fs'); fs.mkdirSync('dist'); fs.writeFileSync('dist/index.html', 'fixture');"),
      writeFile(path.join(web, "fixture-library/package.json"), JSON.stringify({ name: "fixture-library", version: "1.0.0" })),
      writeFile(path.join(web, "fixture-library/index.js"), "module.exports = true;"),
      writeFile(path.join(web, "package-lock.json"), JSON.stringify({
        name: frontend.name, version: frontend.version, lockfileVersion: 3,
        packages: { "": { name: frontend.name, version: frontend.version, dependencies: frontend.dependencies },
          "fixture-library": { name: "fixture-library", version: "1.0.0" },
          "node_modules/fixture-library": { resolved: "fixture-library", link: true } },
      })),
    ]);
    git("init", "-q");
    git("add", "backend", "web");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
    const verdict = await buildVerifierImage({ candidateSha: git("rev-parse", "HEAD"), targetDir: build }, verifyBuilderSettings.parse({
      builder: process.env.TF4_VERIFY_BUILDER_IMAGE, packager: process.env.TF4_VERIFY_PACKAGER_IMAGE,
      mavenMirror: process.env.TF4_VERIFY_MAVEN_MIRROR,
    }));
    assert.equal(verdict.passed, true, verdict.failures.join("; "));
    if (verdict.passed) assert.deepEqual(verdict.dependencies, ["commons-lang3", "fixture-library", "org.apache.commons"]);
  });
