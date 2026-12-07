// Tests live.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, readFile, readdir } from "node:fs/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BudgetedAgent } from "../src/agents/agent.ts";
import { CrossplaneAgent, preflightCrossplane } from "../src/agents/crossplane.ts";
import { checkSalvage } from "../src/checks/salvage.ts";
import { salvagePrompt } from "../src/engine/prompts.ts";
import { tempDir } from "./helpers.ts";

const asm = `* Fake physics constants
WALKSPEED  EQU  3     ; pixels per tick
RUNSPEED   EQU  7     ; pixels per tick
JUMPVEL    EQU  9     ; initial upward velocity
GRAVITY    EQU  2     ; added to fall speed each tick
MAXFALL    EQU  33    ; terminal velocity
TICKRATE   EQU  12    ; simulation ticks per second
* end
`;

test("live: the codex runtime image salvages a tiny records category through Crossplane and the check passes", { skip: process.env.TF4_LIVE !== "1", timeout: 900_000 }, async () => {
  await preflightCrossplane();
  const source = tempDir("live-source");
  mkdirSync(path.join(source, "SRC"));
  writeFileSync(path.join(source, "SRC/PHYS.ASM"), asm);
  const runsRoot = path.resolve("runs");
  const runDir = path.join(runsRoot, `_live-${Date.now()}`);
  const workspace = path.join(runDir, "gameplay");
  await mkdir(path.join(workspace, "source/SRC"), { recursive: true });
  await cp(path.join(source, "SRC/PHYS.ASM"), path.join(workspace, "source/SRC/PHYS.ASM"));
  await mkdir(path.join(workspace, "salvaged"), { recursive: true });
  const agent = new BudgetedAgent(new CrossplaneAgent({ runsRoot, runDir, runtime: "codex", images: { codex: "tf4/agent-codex:0.1.0" }, timeoutSeconds: 900 }),
    path.join(runDir, "receipts"), { perTurnRawTokens: 300_000, perRunRawTokens: 300_000 });
  const category = { id: "gameplay", kind: "records" as const, required: true, output: "salvaged/gameplay.json", check: "records",
    prompt: "Extract movement, jump and fall constants as key to value records with units." };
  const result = await agent.run({ label: "salvage-gameplay-0", cwd: workspace, prompt: await salvagePrompt(category, ["SRC/PHYS.ASM"], []) });
  const check = await checkSalvage({ workspace, category: "gameplay", kind: "records", output: category.output, declared: ["SRC/PHYS.ASM"],
    read: async file => readFile(path.join(source, file)).catch(() => undefined) });
  const receipt = JSON.parse(await readFile(path.join(runDir, "receipts", (await readdir(path.join(runDir, "receipts")))[0]!), "utf8"));
  console.log(`LIVE usage=${JSON.stringify(result.usage)} receipt=${JSON.stringify(receipt.usage)} check=${JSON.stringify({ ok: check.ok, counts: check.counts, problems: check.problems })} runDir=${runDir}`);
  assert.deepEqual(check.problems, []);
  assert.ok(check.ok && (check.counts.entries ?? 0) >= 4);
  assert.ok(result.usage.rawTokens > 0 && result.usage.rawTokens <= 300_000);
});
