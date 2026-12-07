// Tests legacy navigation.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const image = process.env.TF4_TEST_LEGACY_BROWSER_IMAGE;
test("Chromium signs in by navigation and crawls only approved token-gated clicks", { skip: !image, timeout: 30_000 }, () => {
  const fixture = readFileSync(new URL("./fixtures/legacy-navigation.mjs", import.meta.url));
  const output = execFileSync("docker", ["run", "--rm", "--pull=never", "--network", "none", "-i",
    "--entrypoint", "node", image!, "--input-type=module", "-"], { input: fixture, encoding: "utf8", timeout: 25_000 });
  assert.match(output, /unapproved submits and GETs blocked/);
});
