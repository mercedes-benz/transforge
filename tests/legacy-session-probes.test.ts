// Tests legacy session probes.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

async function protectedProbeFixture(statuses: number[], responseText = "") {
  const module = "../images/shared/legacy-session-state.mjs";
  const { observeLegacySession } = await import(module);
  const url = new URL("https://legacy.example.test/start");
  let clock = 0, expired = false, probes = 0;
  const frame = { url: () => url.href, evaluate: async () => expired, locator: () => ({ isVisible: async () => true }) };
  const page = Object.assign(new EventEmitter(), {
    url: frame.url, mainFrame: () => frame, frames: () => [frame],
    context: () => ({ request: { get: async (address: string) => {
      assert.equal(address, url.href);
      const status = statuses[probes++] ?? 401;
      return { status: () => status, url: () => address, text: async () => responseText, dispose: async () => {} };
    } } }),
  });
  const verdicts: { status: number | null; at: string }[] = [];
  const reports: { reason: string; status: number; path: string }[] = [];
  const observe = observeLegacySession(page, { url, marker: "EXPIRED", readySelector: "#menu", keepaliveMinutes: 1,
    report: (report: typeof reports[number]) => reports.push(report),
    recordProbe: (verdict: typeof verdicts[number]) => verdicts.push(verdict) }, () => clock);
  page.emit("response", { url: () => url.href, status: () => 200,
    request: () => ({ isNavigationRequest: () => true, frame: () => frame, method: () => "POST" }) });
  page.emit("framenavigated", frame);
  return { observe, verdicts, reports, advance: (ms: number) => { clock += ms; }, expire: () => { expired = true; }, probes: () => probes };
}

test("a 200 timeout response blocks readiness and records the real HTTP status", async () => {
  const { observe, reports, verdicts } = await protectedProbeFixture([200], "<main>EXPIRED</main>");
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  assert.equal(reports.at(-1)?.reason, "probe-timeout");
  assert.equal(reports.at(-1)?.path, "/start");
  assert.equal(verdicts.at(-1)?.status, 200);
});

test("an operator recheck probes immediately but cannot override a timeout marker", async () => {
  const { observe, expire, probes, reports } = await protectedProbeFixture([401, 200, 200]);
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  assert.equal(await observe("waiting_auth", { force: true }), "ready");
  assert.equal(probes(), 2);
  expire();
  assert.equal(await observe("ready", { force: true }), "waiting_auth");
  assert.equal(probes(), 3);
  assert.equal(reports.at(-1)?.reason, "page-timeout");
});

test("a protected probe retries a 401 and restores readiness after a 200 with the menu still visible", async () => {
  const { observe, verdicts, advance } = await protectedProbeFixture([401, 200]);
  assert.equal(await observe("ready"), "waiting_auth");
  advance(999);
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  assert.equal(verdicts.length, 1);
  advance(1);
  assert.equal(await observe("waiting_auth"), "ready");
  assert.deepEqual(verdicts, [
    { status: 401, at: "1970-01-01T00:00:00.000Z" },
    { status: 200, at: "1970-01-01T00:00:01.000Z" },
  ]);
});

test("a timeout marker blocks a pending probe retry even if the menu stays visible", async () => {
  const { observe, advance, expire, probes } = await protectedProbeFixture([401, 200]);
  assert.equal(await observe("ready"), "waiting_auth");
  expire();
  advance(10_000);
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  assert.equal(probes(), 1);
});

test("failed protected probes stop after three retries at increasing delays", async () => {
  const { observe, advance, probes } = await protectedProbeFixture([]);
  assert.equal(await observe("active"), "waiting_auth");
  for (const [index, ms] of [1000, 2000, 4000].entries()) {
    advance(ms - 1);
    assert.equal(await observe("waiting_auth"), "waiting_auth");
    assert.equal(probes(), index + 1);
    advance(1);
    assert.equal(await observe("waiting_auth"), "waiting_auth");
    assert.equal(probes(), index + 2);
  }
  advance(300_000);
  assert.equal(await observe("waiting_auth"), "waiting_auth");
  assert.equal(probes(), 4);
});
