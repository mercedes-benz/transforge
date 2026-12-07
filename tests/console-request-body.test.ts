// Tests validation of bounded Console JSON request bodies.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import test from "node:test";
import { body } from "../src/console/server-http.ts";

const jsonHeaders = { "content-type": "application/json", "x-tf4-console": "1" };

function request(chunks: readonly Buffer[], headers = jsonHeaders) {
  const req = new IncomingMessage(new Socket());
  req.headers = headers;
  let index = 0;
  req._read = () => { setImmediate(() => req.push(chunks[index++] ?? null)); };
  return req;
}

test("Console accepts JSON at the byte limit and rejects an over-limit stream", async () => {
  const input = Buffer.from(JSON.stringify({ name: "é" }));
  const split = input.indexOf(0xc3) + 1;
  const chunks = [input.subarray(0, split), input.subarray(split)];
  assert.deepEqual(await body(request(chunks), input.byteLength), { name: "é" });
  assert.equal(await body(request(chunks), input.byteLength - 1), undefined);
});

test("Console ignores malformed JSON and requests without both required headers", async () => {
  assert.equal(await body(request([Buffer.from("{")])), undefined);
  const valid = [Buffer.from("{}")];
  assert.equal(await body(request(valid, { ...jsonHeaders, "x-tf4-console": "" })), undefined);
  assert.equal(await body(request(valid, { ...jsonHeaders, "content-type": "text/plain" })), undefined);
});
