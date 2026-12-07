// Tests svf pdf twin.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { loadPlaybook } from "../src/playbook/schema.ts";
import { createPdfTwin } from "../twins/svf-pdf/server.mjs";

test("SVF twin rejects wrong interfaces and returns a PDF bound to the exact request bytes", async () => {
  const playbook = await loadPlaybook("playbooks/java-struts-to-spring-react.yaml");
  assert.equal(playbook.spec?.nfrSchema.find(row => row.id === "print-reports")?.twinModule, "headless-pdf");
  const twin = createPdfTwin();
  twin.listen(0, "127.0.0.1");
  await once(twin, "listening");
  const address = twin.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = "http://127.0.0.1:" + address.port;
  const request = JSON.stringify({ form: "Fixture.xml", mode: "REPORT", output: "PDF",
    userId: "fixture-user", records: [{ label: "synthetic value" }] });
  const post = (route: string, body: string) => fetch(endpoint + route, {
    method: "POST", headers: { "content-type": "application/json" }, body,
  });
  try {
    assert.equal((await post("/", request)).status, 404);
    assert.equal((await post("/v1/render", JSON.stringify({ form: "Fixture.xml" }))).status, 400);
    const response = await post("/v1/render", request);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/pdf");
    const digest = createHash("sha256").update(request).digest("hex");
    assert.equal(response.headers.get("x-tf4-request-sha256"), digest);
    const pdf = await response.text();
    assert.match(pdf, /^%PDF-1\.4/);
    assert.ok(pdf.includes(digest));
    assert.ok(!pdf.includes("synthetic value"));
    const changed = await post("/v1/render", request + " ");
    assert.notEqual(changed.headers.get("x-tf4-request-sha256"), digest);
    assert.notEqual(await changed.text(), pdf);
  } finally {
    await new Promise<void>((resolve, reject) => twin.close(error => error ? reject(error) : resolve()));
  }
});
