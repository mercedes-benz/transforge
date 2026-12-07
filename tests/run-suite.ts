// Implements run suite.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { Client } from "pg";
import { defaultDatabaseUrl } from "../src/esb/dbos.ts";

const files = (await readdir("tests")).filter(file => file.endsWith(".test.ts")).sort().map(file => "tests/" + file);

function run(databaseUrl: string) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", ...files], {
      env: { ...process.env, TF4_DATABASE_URL: databaseUrl }, stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", code => resolve(code ?? 1));
  });
}

if (process.env.TF4_DATABASE_URL) {
  process.exitCode = await run(defaultDatabaseUrl);
} else {
  const maintenance = new URL(defaultDatabaseUrl);
  maintenance.pathname = "/postgres";
  const name = "tf4_test_" + randomUUID().replaceAll("-", "");
  const testDatabase = new URL(maintenance);
  testDatabase.pathname = "/" + name;
  const client = new Client({ connectionString: maintenance.toString(), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query('CREATE DATABASE "' + name + '"');
    try { process.exitCode = await run(testDatabase.toString()); }
    finally { await client.query('DROP DATABASE "' + name + '"'); }
  } finally { await client.end(); }
}
