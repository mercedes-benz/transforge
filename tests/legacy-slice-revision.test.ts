// Tests legacy slice revision.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { git, writeJson } from "../src/engine/fsutil.ts";
import { tableCoverage } from "../src/engine/legacy-slice-coverage.ts";
import { reviseLegacySlices, revisionReceipt, revisionSummary, slicePlanDigest } from "../src/engine/legacy-slice-revision.ts";
import type { LegacySlice, Packet } from "../src/engine/legacy-slices.ts";
import { tempDir } from "./helpers.ts";

test("authorized suffix revision preserves commits, records proven table coverage, and batches siblings", async () => {
  const run = tempDir("revise-slices"), target = path.join(run, "target");
  await mkdir(target);
  git(target, ["init", "-q"]);
  git(target, ["commit", "--allow-empty", "-qm", "base"]);
  const entity = "backend/src/main/java/Item.java", migration = "backend/src/main/resources/db/migration/V1__item.sql";
  for (const file of [entity, migration]) await mkdir(path.dirname(path.join(target, file)), { recursive: true });
  await writeFile(path.join(target, entity), '@Table(name = "item")\nclass Item {}\n');
  await writeFile(path.join(target, migration), "CREATE TABLE item (\n  id NUMERIC NOT NULL,\n  PRIMARY KEY (id)\n);\n");
  git(target, ["add", "--", entity, migration]);
  git(target, ["commit", "-qm", "fixture"]);
  const commit = git(target, ["rev-parse", "HEAD"]);
  const entry: Packet = { unit: { id: "table:item", track: "data", kind: "table" }, anchor: "data", context: [],
    phase: "source", packet: 1, packets: 2, evidence: { tables: [{ name: "ITEM", source: { path: "schema.xml", line: 1 },
      columnFields: ["name", "type", "primary", "foreign", "source"], columns: [["ID", "decimal", true, null, 2]] }] } };
  const sibling = { ...entry, unit: { ...entry.unit, id: "table:other" } };
  const original: LegacySlice[] = [entry, { ...entry, packet: 2 }, sibling, { ...sibling, packet: 2 }]
    .map((packet, i) => ({ id: String(i + 1).repeat(64), estimatedRawTokens: 55_000,
      input: { rules: [], architecture: undefined, entryPointSha256: "a".repeat(64),
        schemaSha256: "b".repeat(64), traceabilitySha256: undefined, work: [packet] } }));
  const authorization = { firstUnstarted: 2, parentPlanSha256: slicePlanDigest(original) };
  await writeJson(path.join(run, "receipts/generation-replan-request.json"), authorization);
  await writeJson(path.join(run, "inventory/generation-slices/1.json"), { id: original[0]!.id, status: "generated", commit });
  const revised = await reviseLegacySlices(run, original, "fixture", 150_000);
  assert.deepEqual(revised.slices[0], original[0]);
  assert.deepEqual(revised.slices[1]?.input.work, original.slice(2).flatMap(slice => slice.input.work));
  assert.deepEqual(revised.coveredUnits, ["table:item"]);
  const receipt = JSON.parse(await readFile(path.join(run, revisionReceipt), "utf8"));
  assert.equal(revisionSummary.parse(receipt).coveredPackets, 1);
  assert.equal(receipt.covered[0].coveredBy, 1);
  assert.deepEqual(receipt.covered[0].evidence.map(({ file }: { file: string }) => file), [entity, migration]);
  await writeFile(path.join(target, migration), "CREATE TABLE item (wrong TEXT);\n");
  git(target, ["add", "--", migration]);
  git(target, ["commit", "-qm", "change migration"]);
  assert.equal(tableCoverage(target, { ...entry, packet: 2 }, entry, commit, git(target, ["rev-parse", "HEAD"])), undefined);
  assert.deepEqual(await reviseLegacySlices(run, original, "fixture", 150_000), revised);
});
