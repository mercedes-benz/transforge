// Tests s3 mock.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { s3Mock } from "../twins/s3-mock/server.mjs";
import { tempDir } from "./helpers.ts";

test("filesystem S3 twin handles bucket and object lifecycle and paginated listings locally", async t => {
  const server = s3Mock(tempDir("s3-mock")).listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}/exchange`;
  const request = (method: string, suffix = "", body?: string) => fetch(endpoint + suffix, { method, body });
  assert.equal((await request("HEAD")).status, 404);
  assert.equal((await request("PUT")).status, 200);
  assert.equal((await request("HEAD")).status, 200);
  const key = "/JARC/a%26b.txt";
  const object = await request("PUT", key, "fixture");
  assert.equal(object.status, 200);
  assert.equal((await request("HEAD", key)).headers.get("etag"), object.headers.get("etag"));
  assert.equal(await (await request("GET", key)).text(), "fixture");
  assert.equal((await request("PUT", "/JARC/other.txt", "second")).status, 200);
  const page = await (await request("GET", "?list-type=2&prefix=JARC%2F&max-keys=1")).text();
  assert.match(page, /JARC\/a&amp;b\.txt/);
  const next = /<NextContinuationToken>([^<]+)/.exec(page)?.[1];
  assert.ok(next);
  assert.match(await (await request("GET", `?list-type=2&continuation-token=${next}`)).text(), /JARC\/other\.txt/);
  assert.equal((await request("PUT", "/%2E%2E%2Fencoded", "literal key")).status, 200);
  assert.equal(await (await request("GET", "/%2E%2E%2Fencoded")).text(), "literal key");
  assert.equal((await request("DELETE", key)).status, 204);
  assert.equal((await request("GET", key)).status, 404);
});
