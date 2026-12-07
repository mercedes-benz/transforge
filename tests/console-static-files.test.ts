// Verifies Console static file responses and read failures.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { once } from "node:events";
import fs, { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { startConsole } from "../src/console/server.ts";
import { defaultDatabaseUrl } from "../src/esb/dbos.ts";
import { tempDir } from "./helpers.ts";

test("console serves existing assets and returns a generic 503 for an unreadable registered asset", async context => {
  const repo = tempDir("console-static");
  context.after(() => rm(repo, { recursive: true, force: true }));
  await mkdir(path.join(repo, "playbooks"));
  await mkdir(path.join(repo, "console"));
  await writeFile(path.join(repo, "console/index.html"), "<h1>Test console</h1>");
  const cwd = context.mock.method(process, "cwd", () => repo);
  const server = await startConsole({ AUTH_DEV_BYPASS: "true", TF4_RUNS_DIR: path.join(repo, "runs") }, 0)
    .finally(() => cwd.mock.restore());
  context.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;

  const html = await fetch(origin);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(await html.text(), "<h1>Test console</h1>");

  const missing = await fetch(origin + "/styles.css");
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), { error: "Console data or runtime is temporarily unavailable." });
});

test("console distinguishes missing run evidence from evidence that fails to read", async context => {
  await DBOS.migrate(defaultDatabaseUrl);
  const runs = tempDir("console-evidence");
  context.after(() => rm(runs, { recursive: true, force: true }));
  const docs = path.join(runs, "demo-1/docs");
  await mkdir(docs, { recursive: true });
  const evidence = path.join(docs, "available.md");
  await writeFile(evidence, "# Available evidence");
  const server = await startConsole({ AUTH_DEV_BYPASS: "true", TF4_RUNS_DIR: runs }, 0);
  context.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}/api/runs/demo-1/file?name=`;
  const available = await fetch(endpoint + "docs/available.md");
  assert.equal(available.status, 200);
  assert.equal(available.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await available.text(), "# Available evidence");

  const missing = await fetch(endpoint + "docs/missing.md");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Artifact not found." });

  const resolved = await realpath(evidence);
  const read = context.mock.method(fs, "readFile", new Proxy(fs.readFile, {
    apply(target, thisArg, args) {
      if (args[0] === resolved)
        return Promise.reject(Object.assign(new Error("Test evidence read failure"), { code: "EACCES" }));
      return Reflect.apply(target, thisArg, args);
    },
  }));
  syncBuiltinESMExports();
  try {
    const unreadable = await fetch(endpoint + "docs/available.md");
    assert.equal(unreadable.status, 503);
    assert.deepEqual(await unreadable.json(), { error: "Console data or runtime is temporarily unavailable." });
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
  }
});
