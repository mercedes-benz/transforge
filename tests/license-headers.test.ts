// Verifies inline licensing and explicit metadata for commentless files.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import test from "node:test";
import { isInternalLicense } from "./internal-license.ts";

test("every publication file has inline SPDX headers or REUSE metadata", () => {
  const holder = "Copyright (c) 2026 Merce" + "des-Benz Group AG";
  const reuse = readFileSync("REUSE.toml", "utf8");
  const annotated = reuse.split("[[annotations]]").slice(1).flatMap(block => {
    assert.match(block, /^SPDX-FileCopyrightText = ".+"$/m);
    assert.match(block, /^SPDX-License-Identifier = "(?:EPL-2\.0|OFL-1\.1)"$/m);
    if (block.includes('SPDX-License-Identifier = "EPL-2.0"'))
      assert.ok(block.split("\n").includes(`SPDX-FileCopyrightText = "${holder}"`));
    const paths = /^path = (\[.+\])$/m.exec(block)?.[1];
    assert.ok(paths);
    return JSON.parse(paths) as string[];
  });
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).split("\0");
  const missing = [...new Set(files)].filter(file => {
    if (!file || !existsSync(file) || /^LICENSE(?:$|S\/)/.test(file) || isInternalLicense(file) ||
      annotated.some(pattern => matchesGlob(file, pattern))) return false;
    const header = readFileSync(file, "utf8").split("\n").slice(0, 12).join("\n");
    const expected = file === "PROVIDER_INFORMATION.md" ? "Merce" + "des-Benz Research and Development India Private Limited" : holder;
    return !header.includes(`SPDX-FileCopyrightText: ${expected}`) ||
      !header.includes("SPDX-License-Identifier" + ": EPL-2.0");
  });
  assert.deepEqual(missing, []);
});
