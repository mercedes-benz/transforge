// Tests verify image kind.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { buildVerifierImage } from "../src/checks/verify-image-builder.ts";
import { pinnedImage } from "../src/checks/verify-kind.ts";

test("verifier images must use immutable digests", () => {
  const digest = `sha256:${"a".repeat(64)}`;
  assert.equal(pinnedImage.safeParse(`tf4/verify@${digest}`).success, true);
  assert.equal(pinnedImage.safeParse(`tf4/verify:latest@${digest}`).success, false);
  assert.equal(pinnedImage.safeParse("tf4/verify:0.1.0").success, false);
});

test("Crossplane verification kind builds a committed candidate and imports its immutable image",
  { skip: process.env.TF4_VERIFY_BUILD !== "1", timeout: 360_000 }, async () => {
    const root = await mkdtemp(path.resolve("runs", "verify-image-fixture-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    try {
      await mkdir(path.join(root, "backend/src/main/java"), { recursive: true });
      await mkdir(path.join(root, "web"));
      await Promise.all([
        writeFile(path.join(root, "backend/pom.xml"), `<project xmlns="http://maven.apache.org/POM/4.0.0">
          <modelVersion>4.0.0</modelVersion><groupId>fixture.example</groupId><artifactId>fixture</artifactId><version>1</version>
          <properties><maven.compiler.release>17</maven.compiler.release></properties>
          <build><plugins>
          <plugin><artifactId>maven-resources-plugin</artifactId><version>3.3.1</version></plugin>
          <plugin><artifactId>maven-compiler-plugin</artifactId><version>3.14.1</version></plugin>
          <plugin><artifactId>maven-surefire-plugin</artifactId><version>3.5.4</version></plugin>
          <plugin><artifactId>maven-jar-plugin</artifactId><version>3.4.2</version>
            <configuration><archive><manifest><mainClass>Fixture</mainClass></manifest></archive></configuration></plugin>
          </plugins></build></project>`),
        writeFile(path.join(root, "backend/src/main/java/Fixture.java"), `class Fixture {
          public static void main(String[] args) { System.out.println("verified fixture"); }
        }`),
        writeFile(path.join(root, "web/package.json"), JSON.stringify({ name: "fixture", version: "1.0.0",
          scripts: { build: "node build.mjs" } })),
        writeFile(path.join(root, "web/package-lock.json"), JSON.stringify({ name: "fixture", version: "1.0.0", lockfileVersion: 3,
          packages: { "": { name: "fixture", version: "1.0.0" } } })),
        writeFile(path.join(root, "web/build.mjs"), 'import {mkdirSync,writeFileSync} from "node:fs"; mkdirSync("dist"); writeFileSync("dist/index.html","fixture");'),
      ]);
      git("init", "-q");
      git("add", "backend", "web");
      git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
      const candidateSha = git("rev-parse", "HEAD");
      await writeFile(path.join(root, "web/build.mjs"), "throw new Error('uncommitted content must not be built');");
      const built = await buildVerifierImage({ candidateSha, targetDir: root }, {
        builder: process.env.TF4_VERIFY_BUILDER_IMAGE ?? "", packager: process.env.TF4_VERIFY_PACKAGER_IMAGE ?? "",
        mavenMirror: process.env.TF4_VERIFY_MAVEN_MIRROR ?? "",
      });
      assert.ok(built.passed, built.failures.join("; "));
      assert.match(built.imageDigest, /^sha256:[a-f0-9]{64}$/);
      assert.equal(built.image, `docker.io/tf4/verified-candidate-${candidateSha}@${built.imageDigest}`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
