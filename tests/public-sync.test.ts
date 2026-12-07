// Verifies the publication archive excludes internal files, not generic source.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

test("public archive keeps EPL-2.0 and generic files without internal docs or history", () => {
  const repo = mkdtempSync(join(tmpdir(), "tf4-public-archive-"));
  try {
    const files = {
      LICENSE: "public license",
      "LICENSE.md": "internal license",
      "LICENSES/LicenseRef-MB-ISL-1.0.txt": "internal license",
      ".publicignore": "# filters\r\n\r\nprivate/**/*.json\r\nextra/",
      "infra/aks/runtime.Dockerfile": "generic build",
      "infra/aks/deploy.env": "internal values",
      "infra/terraform/example.tfvars.example": "example values",
      "infra/terraform/env.tfvars.json": "internal values",
      "docs/HANDOFF-OPS.md": "internal notes",
      "ops/run.sh": "internal script",
      ["projects/ar" + "l.yaml"]: "internal project",
      "private/sub/task.json": "excluded by glob",
      "private/sub/task.md": "kept",
      "extra/task.md": "excluded directory",
    };
    for (const [path, value] of Object.entries(files)) {
      const absolute = join(repo, path);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, value);
    }
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
    git("init", "--quiet", "--template=");
    git("add", "-f", "--", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture");
    writeFileSync(join(repo, ".publicignore"), "LICENSE\n");
    const archive = execFileSync("bash", [resolve("scripts/public-archive.sh"), repo, "HEAD"]);
    const actual = execFileSync("tar", ["-tf", "-"], { input: archive, encoding: "utf8" });
    assert.deepEqual(actual.split("\n").filter(path => path && !path.endsWith("/")).sort(), [
      "LICENSE",
      "infra/aks/runtime.Dockerfile",
      "infra/terraform/example.tfvars.example",
      "private/sub/task.md",
    ]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
