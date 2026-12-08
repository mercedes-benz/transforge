// Implements look and feel.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { copyFile, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { CrossplaneRunner } from "../agents/crossplane.ts";
import type { ReceiptAsset } from "../agents/assets.ts";
import type { Playbook } from "../playbook/schema.ts";

const score = z.number().finite().min(0).max(1);
const visual = z.object({ passed: z.boolean(), ssim: score, dom: score, cssLayout: score });
const exec = promisify(execFile);

/** Returns kind Baseline. */
export async function kindBaseline(address: string) {
  const url = new URL(address);
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    const { stdout } = await exec("docker", ["network", "inspect", "kind", "--format", '{{range .IPAM.Config}}{{println .Gateway}}{{end}}']);
    url.hostname = z.ipv4().parse(stdout.trim().split(/\s+/).find(ip => z.ipv4().safeParse(ip).success));
  }
  return url.href;
}

/** Returns look And Feel. */
export async function lookAndFeel(input: { runsRoot: string; runDir: string; legacy: string; assets?: ReceiptAsset[] } &
  ({ target: string } | { validate: Playbook["validate"]; buildDir: string })) {
  const runtime = "validator-browser";
  const runner = new CrossplaneRunner({ runsRoot: input.runsRoot, runDir: input.runDir, runtime,
    assets: input.assets, images: { [runtime]: "tf4/agent-validator-browser:0.1.0" } });
  const target = "target" in input ? { target: input.target } : { validate: input.validate };
  const { outputDir } = await runner.execute({ label: "look-and-feel", runtime, budget: 1, prompt: "Visual parity fixture",
    task: { kind: "look-and-feel", legacy: await kindBaseline(input.legacy), ...target },
    copies: "buildDir" in input ? { build: input.buildDir, salvaged: path.join(input.runDir, "salvaged") } : undefined,
    timeoutSeconds: 300 });
  const verdict = visual.safeParse(JSON.parse(await readFile(path.join(outputDir, "look-and-feel.json"), "utf8").catch(() => "null")));
  if (!verdict.success) return { passed: false };
  for (const file of ["look-and-feel.json", "legacy-look-and-feel.png", "candidate-look-and-feel.png"])
    await copyFile(path.join(outputDir, file), path.join(input.runDir, file));
  return verdict.data;
}
