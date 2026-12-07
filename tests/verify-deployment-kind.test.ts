// Tests verify deployment kind.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { verifyLegacyDeployment } from "../src/checks/legacy-deployment.ts";
import { readSeedExport } from "../src/checks/legacy-seed-export.ts";
import { legacyTorqueSchema } from "../src/checks/legacy-torque-schema.ts";
import { produceDeployment } from "../src/checks/verify-deployment-producer.ts";
import { buildVerifierImage } from "../src/checks/verify-image-builder.ts";
import { createHash } from "node:crypto";

const pom = `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>3.5.8</version></parent>
  <groupId>fixture</groupId><artifactId>verifier-deployment</artifactId><version>1</version>
  <properties><java.version>17</java.version></properties>
  <dependencies>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-actuator</artifactId></dependency>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-jdbc</artifactId></dependency>
    <dependency><groupId>org.postgresql</groupId><artifactId>postgresql</artifactId></dependency>
  </dependencies>
  <build><plugins><plugin><groupId>org.springframework.boot</groupId><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build>
</project>`;

test("Crossplane starts a pinned candidate and verifies PostgreSQL schema, Flyway history, probes and operator seed",
  { skip: process.env.TF4_VERIFY_DEPLOY !== "1", timeout: 500_000 }, async () => {
    const root = await mkdtemp(path.resolve("runs", "verify-deploy-fixture-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    try {
      const source = {
        "BaseItemPeer.java": 'class BaseItemPeer { static String TABLE_NAME="ITEM"; static String ID="ITEM.ID"; static String PRICE="ITEM.PRICE"; }',
        "ItemMapBuilder.java": `class ItemMapBuilder { void map() {
          db.addTable("ITEM");
          ColumnMap c = new ColumnMap("ITEM.ID", tMap);
          c.setType(new Integer(0));
          c.setPrimaryKey(true);
          tMap.addColumn(c);
          c = new ColumnMap("ITEM.PRICE", tMap);
          c.setType(new BigDecimal(0));
          tMap.addColumn(c);
        } }`,
      };
      await Promise.all(Object.entries({
        ...source, "backend/pom.xml": pom, "backend/src/main/resources/db/migration/V1__seed.sql":
          "CREATE TABLE item(id INTEGER PRIMARY KEY, price NUMERIC(6,2)); INSERT INTO item VALUES (7, 12.50);",
        "backend/src/main/java/fixture/App.java": `package fixture;
          import org.springframework.boot.SpringApplication;
          import org.springframework.boot.autoconfigure.SpringBootApplication;
          @SpringBootApplication public class App {
            public static void main(String[] args) { SpringApplication.run(App.class, args); }
          }`,
        "web/package.json": '{"name":"fixture","version":"1.0.0","scripts":{"build":"node build.mjs"}}',
        "web/package-lock.json": '{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.0"}}}',
        "web/build.mjs": 'import {mkdirSync,writeFileSync} from "node:fs"; mkdirSync("dist"); writeFileSync("dist/index.html","fixture");',
      }).map(async ([file, value]) => {
        const location = path.join(root, file);
        await mkdir(path.dirname(location), { recursive: true });
        await writeFile(location, value);
      }));
      git("init", "-q");
      git("add", "backend", "web");
      git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "deployment fixture");
      const candidateSha = git("rev-parse", "HEAD");
      const built = await buildVerifierImage({ candidateSha, targetDir: root }, {
        builder: process.env.TF4_VERIFY_BUILDER_IMAGE ?? "", packager: process.env.TF4_VERIFY_PACKAGER_IMAGE ?? "",
        mavenMirror: process.env.TF4_VERIFY_MAVEN_MIRROR ?? "",
      });
      assert.ok(built.passed, built.failures.join("; "));
      const binding = { runId: "deploy-fixture", candidateSha, imageDigest: built.imageDigest };
      const schema = await legacyTorqueSchema(root, candidateSha, Object.keys(source), ["ITEM"]);
      const exported = JSON.stringify({ version: 1, sourceCommit: candidateSha,
        tables: [{ table: "ITEM", rows: [{ id: 7, price: "12.50" }] }] });
      await writeFile(path.join(root, "export.json"), exported);
      const expected = await readSeedExport(root,
        { path: "export.json", sha256: createHash("sha256").update(exported).digest("hex") }, candidateSha, schema.tables);
      const receipt = await produceDeployment(binding, root, {
        postgres: process.env.TF4_VERIFY_POSTGRES_IMAGE ?? "", flyway: process.env.TF4_VERIFY_FLYWAY_IMAGE ?? "",
      });
      assert.deepEqual(receipt.flyway.history.map(row => row.version), ["1"]);
      const verdict = await verifyLegacyDeployment(binding, schema, expected, async () => receipt);
      assert.ok(verdict.passed, verdict.failures.join("\n"));
      assert.equal((await verifyLegacyDeployment(binding, schema, undefined, async () => receipt)).passed, false);
      assert.equal((await verifyLegacyDeployment({ ...binding, runId: "foreign" }, schema, expected, async () => receipt)).passed, false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
