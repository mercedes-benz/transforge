// Tests legacy step revision.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { git, writeJson } from "../src/engine/fsutil.ts";
import { reviseGenerationStepLimit } from "../src/engine/legacy-step-revision.ts";
import type { LegacySlice, Packet } from "../src/engine/legacy-slices.ts";
import { generateLegacyDraft } from "../src/engine/legacy-draft.ts";
import { AgentStepLimitExceeded, BudgetedAgent, type Agent } from "../src/agents/agent.ts";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { legacyEntryPoints } from "../src/engine/legacy-entry-points.ts";
import { planLegacyInventory } from "../src/engine/legacy-plan.ts";
import { jsonDigest } from "../src/engine/nfr-contract-revision.ts";
import { tempDir } from "./helpers.ts";

const packet = (name: string): Packet => ({ unit: { id: `table:${name}`, kind: "table", track: "data" },
  anchor: "data", phase: "source", packet: 1, packets: 1, context: [{ path: `${name}.xml`, line: 1, text: name }] });
const slice = (id: string, ...work: Packet[]): LegacySlice => ({
  id: id.repeat(64), input: { work, rules: [], entryPointSha256: "f".repeat(64), architecture: undefined,
    schemaSha256: undefined, traceabilitySha256: undefined }, estimatedRawTokens: 1000,
});

test("only consecutive step-limit attempts revise the uncompleted slice; its ledger and revision chain are immutable", async () => {
  const run = tempDir("step-revision"), target = path.join(run, "target");
  await mkdir(target);
  git(target, ["init", "-q"]);
  git(target, ["commit", "--allow-empty", "-qm", "fixture"]);
  const commit = git(target, ["rev-parse", "HEAD"]);
  const parent = [slice("a", packet("prior")), slice("b", packet("prerequisite"), packet("dependent")), slice("c", packet("suffix"))];
  const ledger = path.join(run, "inventory/generation-slices/1.json");
  const entry = { id: parent[0]!.id, status: "generated", commit };
  await writeJson(ledger, entry);
  const before = await readFile(ledger, "utf8");
  const turn = (n: number, step: boolean, budget = false) => writeJson(path.join(run, "receipts", `00${n}-enterprise-generate-2.json`),
    { label: "enterprise-generate-2", stoppedForStepLimit: step, stoppedForBudget: budget, runTotalRawTokens: n * 100, perTurnRawTokens: 600_000 });
  await turn(1, true);
  await turn(2, true, true);
  await turn(3, true);
  const revise = () => reviseGenerationStepLimit(run, parent, "fixture prompt", 150_000);
  assert.deepEqual(await revise(), parent);
  await turn(4, true);
  const revised = await revise();
  assert.deepEqual(revised.map(row => row.input.work.map(item => item.unit.id)), [
    ["table:prior"], ["table:prerequisite"], ["table:dependent"], ["table:suffix"],
  ]);
  assert.equal(revised[0], parent[0]);
  assert.equal(revised[3], parent[2]);
  assert.equal(await readFile(ledger, "utf8"), before);
  assert.deepEqual(await revise(), revised);
  await writeFile(ledger, before + "\n");
  await assert.rejects(revise(), /evidence binding/);
});

test("a Retry loads the revision and dispatches a separate cited-source packet for each pending unit", async () => {
  const run = tempDir("step-retry"), target = path.join(run, "target"), receipts = path.join(run, "receipts");
  await mkdir(target);
  git(target, ["init", "-q"]);
  git(target, ["commit", "--allow-empty", "-qm", "fixture"]);
  const sources = ["ITEM", "ORDER_HEADER"].map(name => ({
    path: `${name}.xml`, line: 1, text: `<database><table name="${name}"/></database>`, encoding: "utf-8" as const,
  }));
  const inventory = extractLegacyInventory(sources, { errorCode: /^ERR\d+$/ });
  const { units } = planLegacyInventory(inventory, [{ id: "database", archetype: "data-migration", dependsOn: [] }]);
  assert.equal(units.length, 2);
  for (const [index, unit] of units.entries()) {
    const source = inventory.nodes.find(node => node.id === unit.id)!.citations[0]!;
    const file = sources.find(item => item.path === source.path)!;
    await mkdir(path.join(run, "source"), { recursive: true });
    await writeFile(path.join(run, "source", file.path), file.text);
    await writeJson(path.join(run, "inventory", "units", `${index + 1}.json`), {
      id: unit.id, status: "context-ready", maxContextTokens: 500,
      packets: [{ citations: [{ path: file.path, line: 1 }], sha256: jsonDigest([{ path: file.path, line: 1, text: file.text }]) }],
    });
  }
  const plan = { units, nodes: inventory.nodes, entryPoints: legacyEntryPoints(inventory, "a".repeat(40)) };
  const inputs: string[][] = [];
  let calls = 0;
  const rawAgent: Agent = { async run(turn) {
    const contract = JSON.parse(await readFile(path.join(turn.inputs!.contract!, "units.json"), "utf8"));
    const cited: string[] = contract.work.flatMap((item: Packet) => item.context.map(row => row.path));
    inputs.push(cited);
    assert.deepEqual((await readdir(turn.inputs!.legacy!)).sort(), [...cited].sort());
    const index = ++calls;
    const usage = { inputTokens: 200, outputTokens: 50, rawTokens: 250 };
    if (index === 2) throw new Error("runtime unavailable");
    if (index <= 4) return { usage, lastMessage: "16 exceeded", stoppedForStepLimit: true };
    await mkdir(path.join(turn.cwd, "backend/src"), { recursive: true });
    await writeFile(path.join(turn.cwd, "backend/src", `Unit${index}.java`), `class Unit${index} {}`);
    return { usage, lastMessage: "completed" };
  } };
  const replay = () => generateLegacyDraft({ run: async (_name, fn) => fn() },
    new BudgetedAgent(rawAgent, receipts, { perTurnRawTokens: 60_000, perRunRawTokens: 1_000_000 }),
    run, plan, [], async () => ({ failures: [], patchable: false }), { maxConvertIterations: 2 }, 60_000);
  await assert.rejects(replay(), AgentStepLimitExceeded);
  await assert.rejects(replay(), /runtime unavailable/);
  await assert.rejects(replay(), AgentStepLimitExceeded);
  await assert.rejects(replay(), AgentStepLimitExceeded);
  await replay();
  assert.deepEqual(inputs.map(input => input.length), [2, 2, 2, 2, 1, 1]);
  assert.deepEqual(inputs.slice(4).flat(), inputs[0]);
});
