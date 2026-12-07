// Verifies inline licensing and explicit metadata for commentless files.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import test from "node:test";
import { isInternalLicense } from "./internal-license.ts";

test("every publication file has inline SPDX headers or REUSE metadata", () => {
  const reuse = readFileSync("REUSE.toml", "utf8");
  const annotated = reuse.split("[[annotations]]").slice(1).flatMap(block => {
    assert.match(block, /^SPDX-FileCopyrightText = ".+"$/m);
    assert.match(block, /^SPDX-License-Identifier = "(?:EPL-2\.0|OFL-1\.1)"$/m);
    const paths = /^path = (\[.+\])$/m.exec(block)?.[1];
    assert.ok(paths);
    return JSON.parse(paths) as string[];
  });
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).split("\0");
  const missing = [...new Set(files)].filter(file => {
    if (!file || !existsSync(file) || /^LICENSE(?:$|S\/)/.test(file) || isInternalLicense(file) ||
      annotated.some(pattern => matchesGlob(file, pattern))) return false;
    const header = readFileSync(file, "utf8").split("\n").slice(0, 12).join("\n");
    const holder = "Merce" + "des-Benz Research and Development India Private Limited";
    return !header.includes(`SPDX-FileCopyrightText: ${holder}`) ||
      !header.includes("SPDX-License-Identifier" + ": EPL-2.0");
  });
  assert.deepEqual(missing, []);
});
