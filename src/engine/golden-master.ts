// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { contractDigest, type FrozenTwinContract } from "./twin-contract-freeze.ts";
import { bundleDigest, bundleId, maxBundleBytes, type GoldenMasterStore } from "./golden-master-store.ts";

const checkId = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
const count = z.number().int().min(0).max(1_000_000);
const status = z.number().int().min(100).max(599);
const http = { id: checkId, status, assertions: z.array(z.boolean()).max(100), counts: z.array(count).max(100) };
const browser = { id: checkId, matched: z.boolean() };
const database = { id: checkId, count };
const fixtures = z.strictObject({
  http: z.array(z.strictObject(http)).min(1).max(100),
  browser: z.array(z.strictObject(browser)).min(1).max(100),
  database: z.array(z.strictObject(database)).min(1).max(100),
});
const observation = z.object({
  http: z.array(z.object(http)).min(1).max(100),
  browser: z.array(z.object(browser)).min(1).max(100),
  database: z.array(z.object(database)).min(1).max(100),
});
export const goldenMasterBundle = z.strictObject({
  version: z.literal(1), kind: z.literal("legacy-golden-master"),
  source: z.string().regex(/^[0-9a-f]{40}$/), contractDigest: bundleId, fixtures,
});
type Fixtures = z.infer<typeof fixtures>;

export type GoldenMasterObserver<T> = (context: T, contract: FrozenTwinContract) => Promise<unknown>;

export function sanitizeFixtures(value: unknown): Fixtures {
  const parsed = observation.safeParse(value);
  if (!parsed.success) throw new Error("Invalid Golden Master observations.");
  const order = <T extends { id: string }>(items: T[]) => items.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { http: order(parsed.data.http), browser: order(parsed.data.browser), database: order(parsed.data.database) };
}

export function covers(contract: FrozenTwinContract, samples: Fixtures) {
  const exact = (expected: string[], actual: { id: string }[]) =>
    expected.length === actual.length && new Set(actual.map(check => check.id)).size === actual.length &&
    expected.every(id => actual.some(check => check.id === id));
  return !!contract.goldenMaster &&
    exact(contract.api.map(check => check.id), samples.http) &&
    exact(contract.behavior.browser.map(check => check.id), samples.browser) &&
    exact(contract.goldenMaster.database, samples.database) &&
    contract.api.every(check => {
      const measured = samples.http.find(item => item.id === check.id);
      return measured?.assertions.length === check.compareFields.length && measured.counts.length === check.compareArrayCounts.length;
    });
}

export async function recordGoldenMaster(store: GoldenMasterStore, contract: FrozenTwinContract, observation: unknown) {
  const samples = sanitizeFixtures(observation);
  if (!covers(contract, samples)) throw new Error("Golden Master fixture coverage is incomplete.");
  const healthy = contract.api.every(check => samples.http.some(item => item.id === check.id && item.assertions.every(Boolean) &&
    item.status === (typeof check.expectedStatus === "number" ? check.expectedStatus : check.expectedStatus.legacy))) &&
    samples.browser.every(check => check.matched);
  if (!healthy) throw new Error("The legacy fixture does not meet the reviewed contract.");
  const contents = Buffer.from(JSON.stringify(goldenMasterBundle.parse({ version: 1, kind: "legacy-golden-master",
    source: contract.source, contractDigest: contractDigest(contract), fixtures: samples })));
  if (contents.length > maxBundleBytes) throw new Error("Golden Master bundle exceeds its size limit.");
  const id = bundleDigest(contents);
  await store.put(id, contents);
  const saved = await store.get(id);
  if (!saved || saved.length > maxBundleBytes || bundleDigest(saved) !== id) throw new Error("Golden Master bundle could not be verified.");
  return id;
}

export type LegacyGoldenMasterContext = { runId: string; sourceRoot: string };
