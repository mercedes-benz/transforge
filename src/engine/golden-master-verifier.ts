// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { isDeepStrictEqual } from "node:util";
import { bundleDigest, bundleId, maxBundleBytes, type GoldenMasterStore } from "./golden-master-store.ts";
import { covers, goldenMasterBundle, sanitizeFixtures } from "./golden-master.ts";
import { contractDigest, type FrozenTwinContract } from "./twin-contract-freeze.ts";

const failed = (reason: string) => ({ passed: false as const, reason });

export async function verifyGoldenMaster(store: GoldenMasterStore, id: string | undefined, contract: FrozenTwinContract,
  observe?: () => Promise<unknown>) {
  if (!id) return failed("missing-bundle");
  if (!bundleId.safeParse(id).success) return failed("invalid-bundle");
  let bytes: Uint8Array | undefined;
  try { bytes = await store.get(id); }
  catch { return failed("unreadable-bundle"); }
  if (!bytes) return failed("missing-bundle");
  if (bytes.length > maxBundleBytes || bundleDigest(bytes) !== id) return failed("bundle-integrity");
  let parsed: ReturnType<typeof goldenMasterBundle.safeParse>;
  try { parsed = goldenMasterBundle.safeParse(JSON.parse(Buffer.from(bytes).toString("utf8"))); }
  catch { return failed("invalid-bundle"); }
  if (!parsed.success) return failed("invalid-bundle");
  const baseline = parsed.data;
  if (baseline.source !== contract.source) return failed("stale-source");
  if (baseline.contractDigest !== contractDigest(contract)) return failed("stale-contract");
  if (!covers(contract, baseline.fixtures)) return failed("missing-baseline-coverage");
  if (!observe) return failed("missing-candidate-observer");
  let candidate: ReturnType<typeof sanitizeFixtures>;
  try { candidate = sanitizeFixtures(await observe()); }
  catch { return failed("invalid-candidate-observations"); }
  if (!covers(contract, candidate)) return failed("missing-candidate-coverage");

  const http = contract.api.every(check => {
    const before = baseline.fixtures.http.find(item => item.id === check.id);
    const after = candidate.http.find(item => item.id === check.id);
    const expected = typeof check.expectedStatus === "number" ? { legacy: check.expectedStatus, target: check.expectedStatus } : check.expectedStatus;
    return before?.status === expected.legacy && after?.status === expected.target && before.assertions.every(Boolean) &&
      isDeepStrictEqual(before.assertions, after.assertions) && isDeepStrictEqual(before.counts, after.counts);
  });
  const browser = baseline.fixtures.browser.every(check => check.matched) && candidate.browser.every(check => check.matched);
  const database = isDeepStrictEqual(sanitizeFixtures(baseline.fixtures).database, candidate.database);
  return { passed: http && browser && database, http, browser, database };
}
