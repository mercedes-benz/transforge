// Tests signin vision.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { PNG } from "pngjs";
import { visionAgreement } from "../src/engine/legacy-signin-vision.ts";

const modelModule = "../images/shared/signin-vision.mjs";
const config = { CODEX_BASE_URL: "https://vision.fixture.invalid/v1", CODEX_API_KEY: "FAKE-KEY-FOR-TESTING" };

test("vision job sends fixture PNGs only to the configured endpoint and records bounded classifications", async () => {
  const { classifySignInImage } = await import(modelModule);
  for (const [classification, reason, color] of [
    ["signed_in", "authenticated_layout", 95], ["login", "login_controls", 150],
    ["timeout", "session_expired_notice", 210], ["error", "error_or_unrecognized", 0],
  ] as const) {
    const fixture = new PNG({ width: 48, height: 32 });
    fixture.data.fill(color);
    const image = PNG.sync.write(fixture);
    const result = await classifySignInImage(image, config, async (url: URL, options: RequestInit) => {
      assert.equal(url.href, "https://vision.fixture.invalid/v1/responses");
      assert.equal(options.redirect, "error");
      const input = JSON.parse(String(options.body));
      assert.equal(input.model, "gpt-6-luna");
      assert.equal(input.store, false);
      assert.equal(input.input[0].content[1].image_url, `data:image/png;base64,${image.toString("base64")}`);
      return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ classification }) }] }] });
    });
    assert.equal(result.classification, classification);
    assert.equal(result.reason, reason);
  }
});

test("vision job does not send invalid images or store arbitrary model text", async () => {
  const { classifySignInImage } = await import(modelModule);
  await assert.rejects(() => classifySignInImage(Buffer.from("not a PNG"), config, () => assert.fail("sent invalid image")));
  const image = PNG.sync.write(new PNG({ width: 12, height: 12 }));
  await assert.rejects(() => classifySignInImage(image, { ...config, CODEX_BASE_URL: "http://vision.fixture.invalid" },
    () => assert.fail("sent image over HTTP")));
  await assert.rejects(() => classifySignInImage(image, config, async () => Response.json({
    output: [{ type: "message", content: [{ type: "output_text", text: '{"classification":"signed_in","reason":"untrusted text"}' }] }],
  })), /Invalid vision classification/);
});

test("a positive vision classification only counts with current, independent sign-in evidence", () => {
  const at = "2026-12-07T00:00:00.000Z";
  const signedIn = { classification: "signed_in", reason: "authenticated_layout" } as const;
  const probe = { kind: "navigation", path: "/app", status: 200, at, reason: "passed", readySelector: "#menu",
    readyMatched: true, timeoutMarker: "EXPIRED", timeoutMatched: false, negativeMatched: [] } as const;
  assert.equal(visionAgreement(signedIn, at, { ...probe, negativeMatched: [] }), "corroborated");
  assert.equal(visionAgreement(signedIn, at, undefined), "not-corroborated");
  assert.equal(visionAgreement(signedIn, "2026-12-07T00:01:00.000Z", { ...probe, negativeMatched: [] }), "not-corroborated");
  assert.equal(visionAgreement(signedIn, at, { ...probe, negativeMatched: ["#timeout"] }), "not-corroborated");
  assert.equal(visionAgreement({ classification: "timeout", reason: "session_expired_notice" }, at,
    { ...probe, negativeMatched: [] }), "not-corroborated");
});

test("capture is limited to a unique reviewed region and discards images when the document changes", async () => {
  const module = "../images/shared/legacy-signin-snapshot.mjs";
  const { captureSignInRegion } = await import(module);
  const image = PNG.sync.write(new PNG({ width: 12, height: 12 }));
  let document = 1;
  let navigate = false;
  const locator = {
    count: async () => 1, isVisible: async () => true, evaluate: async () => false,
    boundingBox: async () => ({ width: 12, height: 12 }),
    screenshot: async (options: { mask: unknown[]; style: string }) => {
      assert.equal(options.mask.length, 1);
      assert.match(options.style, /text-fill-color: transparent/);
      if (navigate) document++;
      return image;
    },
  };
  const page = { locator: (selector: string) => selector === "#reviewed" ? locator : { mask: selector } };
  const current = () => ({ document, address: "https://legacy.fixture.invalid/home", at: "2026-12-07T00:00:00Z" });
  assert.deepEqual((await captureSignInRegion(page, "#reviewed", current)).image, image);
  navigate = true;
  assert.equal(await captureSignInRegion(page, "#reviewed", current), undefined);
});
