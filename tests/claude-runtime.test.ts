// Tests claude runtime.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { runClaude, type ClaudeLauncher } from "../images/shared/claude.mjs";

const turn = { prompt: "fixture prompt", workspace: process.cwd(), budget: 100, startedAt: "2026-12-05T00:00:00Z" };

test("Claude fails closed without a credential and does not invoke the CLI", async () => {
  const result = await runClaude({ ...turn, launch: () => { throw new Error("unexpected CLI call"); } });
  assert.equal(result.status, "failed");
  assert.equal(result.summary, "Claude credential missing.");
  assert.deepEqual(result.receipt.usage, { input: 0, cached: 0, output: 0 });
});

test("Claude passes prompt on stdin and records usage without retaining CLI output", async () => {
  const key = "FAKE-KEY-FOR-TESTING";
  const launch: ClaudeLauncher = (command, args, options) => {
    assert.equal(command, "claude");
    assert.ok(Array.isArray(args) && args.includes("--print") && !args.includes(key) && !args.includes(turn.prompt));
    assert.deepEqual(args.slice(-2), ["--model", "fixture-model"]);
    assert.equal(options?.env?.ANTHROPIC_API_KEY, key);
    assert.equal(options?.env?.DEVIN_API_KEY, undefined);
    return spawn(process.execPath, ["-e", `
      let prompt = "";
      process.stdin.on("data", chunk => prompt += chunk);
      process.stdin.on("end", () => {
        if (prompt !== "fixture prompt") process.exit(7);
        console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,result:process.env.ANTHROPIC_API_KEY,
          usage:{input_tokens:10,cache_creation_input_tokens:8,cache_read_input_tokens:4,output_tokens:2}}));
      });
    `], { ...options, stdio: ["pipe", "pipe", "ignore"] });
  };
  const result = await runClaude({ ...turn, key, model: "fixture-model", launch });
  assert.equal(result.status, "completed");
  assert.equal(result.receipt.runtime, "claude-code");
  assert.equal(result.receipt.model, "fixture-model");
  assert.deepEqual(result.receipt.usage, { input: 22, cached: 4, output: 2 });
  assert.ok(!JSON.stringify(result).includes(key));
  assert.equal((await runClaude({ ...turn, key, model: "fixture-model", launch, budget: 23 })).status, "budget-exceeded");
});
