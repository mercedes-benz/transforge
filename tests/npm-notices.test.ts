// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectNotices } from "../scripts/npm-notices.mjs";

test("reports installed licenses and notices; exceptions never waive a missing license", () => {
  const root = mkdtempSync(join(tmpdir(), "tf4-notices-"));
  try {
    const dir = join(root, "node_modules", "example");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(root, "package-lock.json"), JSON.stringify({
      lockfileVersion: 3,
      packages: { "": {}, "node_modules/example": { version: "1.0.0" }, "node_modules/other": { optional: true } },
    }));
    const manifest = join(dir, "package.json");
    const notice = join(dir, "LICENSE");
    const allowed = { "example@1.0.0": "Generic MIT text, no attribution." };
    const sample = { name: "example", version: "1.0.0" };
    writeFileSync(manifest, JSON.stringify(sample));
    writeFileSync(notice, "MIT License\nCopyright holders are not liable.\n");
    assert.throws(() => collectNotices(root, allowed), /no declared license/);
    writeFileSync(manifest, JSON.stringify({ ...sample, license: "MIT" }));
    assert.throws(() => collectNotices(root, {}), /no shipped copyright statement/);
    assert.match(collectNotices(root, allowed)[0]!, /Generic MIT text/);
    writeFileSync(notice, "MIT License\nCopyright Ada Example\n");
    assert.throws(() => collectNotices(root, allowed), /remove stale copyright exception/);
    assert.match(collectNotices(root, {})[0]!, /License: MIT\nCopyright:\nCopyright Ada Example\n--- LICENSE ---\nMIT License/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
