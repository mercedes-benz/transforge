// Tests kind.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { BudgetedAgent } from "../src/agents/agent.ts";
import { readRunAssets } from "../src/agents/assets.ts";
import { CrossplaneBlocks } from "../src/blocks/browser.ts";
import { CrossplaneAgent, CrossplaneRunner, kubectl, preflightCrossplane } from "../src/agents/crossplane.ts";
import { projectedAssets } from "../src/agents/mount-assets.ts";
import { DbosEsb, sendApproval } from "../src/esb/dbos.ts";
import { registerRunWorkflow } from "../src/engine/run.ts";
import { git } from "../src/engine/fsutil.ts";
import { fakeSource, page, png, tempDir, writeFixtureFiles } from "./helpers.ts";
import { createHash } from "node:crypto";

const enabled = process.env.TF4_KIND === "1";
const runsDir = path.resolve("runs");
const canvas = { width: 8, height: 9 };

/** The fake runtime image runs this script in the container: same behaviour as the in-process fake agent. */
const fakeScript = () => {
  const bytes = png(2, 3);
  return `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const png = Buffer.from(${JSON.stringify(bytes.toString("base64"))}, "base64");
const good = ${JSON.stringify(page(true, `<canvas width="${canvas.width}" height="${canvas.height}"></canvas>`))}, bad = ${JSON.stringify(page(false))};
export default async ({ task, workspace }) => {
  if (!readFileSync("/tf4/agent/codex.yaml", "utf8").includes("runtime: codex") ||
      !readFileSync("/tf4/skills/source-fidelity.md", "utf8").startsWith("Never invent") ||
      readFileSync("/tf4/prompts/prompt.md", "utf8") !== readFileSync("/work/input/prompt.md", "utf8"))
    throw new Error("Incorrect mounted agent assets");
  const write = (file, content) => { mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true }); writeFileSync(path.join(workspace, file), content); };
  const attempt = Number(task.label.split("-").at(-1));
  if (task.label.startsWith("salvage-art")) {
    write("salvaged/art/f1.png", png);
    write("salvaged/art.json", JSON.stringify({ kind: "images", frames: [{ id: "f1", png: "salvaged/art/f1.png", width: 2, height: 3, anchorX: 0, anchorY: 0, palette: ["#000000"], sha256: ${JSON.stringify(createHash("sha256").update(bytes).digest("hex"))}, citation: { path: "SRC/GFX.BIN", offset: 0, length: 16 } }] }));
  } else if (task.label.startsWith("salvage-gameplay")) {
    write("salvaged/gameplay.json", JSON.stringify({ kind: "records", rules: { walk: { value: 3, unit: "px", citation: { path: "SRC/PHYS.ASM", line: attempt === 0 ? 99 : 1 } } } }));
  } else if (task.label.startsWith("convert-")) write("web/serve.mjs", attempt > 0 ? good : bad);
  return "done";
};
`;
};

async function waitFor(condition: () => boolean, what: string) {
  for (let i = 0; i < 1200; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(`timed out waiting for ${what}`);
}

test("every agent turn runs as a Crossplane-managed Job: salvage → gate → convert → validate with the fake runtime image", { skip: !enabled, timeout: 900_000 }, async () => {
  await preflightCrossplane();
  const esb = new DbosEsb();
  const source = fakeSource();
  const targetRepo = path.join(tempDir("kind-target"), "fake.git");
  const files = writeFixtureFiles(source, targetRepo);
  const assets = await readRunAssets(process.cwd(), path.resolve("playbooks/apple2-6502-html5.yaml"), "codex");
  const created: string[] = [];
  const workflow = registerRunWorkflow(esb, { runsDir, agentFor: (_id, runDir, budgets, agent) => {
    created.push(runDir);
    return new BudgetedAgent(new CrossplaneAgent({ runsRoot: runsDir, runDir, runtime: "fake", images: agent.images, assets, timeoutSeconds: 180, pollMs: 1000, fakeScript: fakeScript() }), path.join(runDir, "receipts"), budgets);
  }, blocksFor: (_id, runDir, agent) => new CrossplaneBlocks({ runsRoot: runsDir, runDir, runtime: "validator-browser", images: agent.images, pollMs: 1000 }) });
  await esb.launch();
  const runId = `kind-${Date.now()}`;
  try {
    const handle = await esb.start(workflow, runId, { runId, projectFile: files.projectFile, playbookFile: files.playbookFile });
    const statusFile = path.join(runsDir, runId, "status.json");
    await waitFor(() => existsSync(statusFile) && readFileSync(statusFile, "utf8").includes("waiting-for-assets-approval"), "the assets gate");
    await sendApproval(runId, "assets", { by: "tester", reason: "kind test", at: new Date().toISOString() });
    const result = await handle.result() as { outcomes: { slice: string; iterations: number }[] };
    assert.deepEqual(result.outcomes.map(item => [item.slice, item.iterations]), [["s1", 2]]);
    const turns = readdirSync(path.join(runsDir, runId, "agent")).sort();
    assert.deepEqual(turns.map(turn => turn.slice(4)), [
      "salvage-art-0", "salvage-gameplay-0", "salvage-gameplay-1", "contact-sheet",
      "convert-s1-0", "validate-s1-0", "convert-s1-1", "validate-s1-1",
    ]);
    const turnDir = (label: string) => path.join(runsDir, runId, "agent", turns.find(turn => turn.endsWith(`-${label}`))!);
    assert.ok(existsSync(path.join(turnDir("contact-sheet"), "input/sheet/salvaged/art/f1.png")));
    const walkPng = (attempt: number) => PNG.sync.read(readFileSync(path.join(turnDir(`validate-s1-${attempt}`), "output/walk.png")));
    const pageShot = walkPng(0);
    assert.ok(pageShot.width > canvas.width && pageShot.height > canvas.height, "a page without a canvas falls back to a viewport screenshot");
    const canvasShot = walkPng(1);
    assert.deepEqual({ width: canvasShot.width, height: canvasShot.height }, canvas, "a canvas is captured at its native dimensions");
    const records = turns.map(turn => JSON.parse(readFileSync(path.join(runsDir, runId, "agent", turn, "agentrun.json"), "utf8")));
    assert.equal(records.length, turns.length);
    assert.ok(records[0].spec.crossplane.resourceRefs.some((ref: { kind: string }) => ref.kind === "Object"), "the Job is managed through a Crossplane Object");
    assert.ok(!records[0].spec.secretName, "the fake agent Job has no LLM Secret");
    const validators = records.filter(item => item.spec.runtime === "validator-browser");
    assert.equal(validators.length, 3);
    assert.ok(validators.every(item => !item.spec.secretName), "validator Jobs have no LLM Secret");
    const resources = () => execFileSync("kubectl", ["--context", "kind-tf4", "-n", "tf4", "get",
      "agentruns,objects.kubernetes.m.crossplane.io,jobs", "-o", "name"], { encoding: "utf8" });
    await waitFor(() => !resources().includes(runId), "AgentRun, Object and Job cleanup");
    assert.equal(git(targetRepo, ["rev-parse", `tf4/${runId}/s1`]).length, 40);
  } finally {
    const { name } = projectedAssets(runId, "unused", assets, "");
    try { await kubectl(["delete", "agentassets", name, "-n", "tf4", "--ignore-not-found"]); }
    finally { await esb.shutdown(); }
  }
});

test("fixed-tick scenarios check manual browser state and reject a wrong expectation", { skip: !enabled, timeout: 90_000 }, async () => {
  const runId = `frames-${Date.now()}`;
  const build = path.join(tempDir("frames-target"), "build");
  mkdirSync(build);
  const script = `<script>
let tick = 0, x = 0, level = 1, room = 1;
if (new URLSearchParams(location.search).get("tf4-step") === "1") {
  setTimeout(() => {
    window.__STEP_FRAME__ = ({ keys }) => { tick++; if (keys.includes("Right")) x += 2; };
    window.__GET_STATE__ = () => ({ tick, x, level, room });
    window.__POSITION_ROOM__ = state => { room = state.room; return window.__GET_STATE__(); };
    window.__CUT_ROOM__ = direction => { if (direction === "right") room++; return window.__GET_STATE__(); };
    window.__LOAD_LEVEL__ = async value => {
      await new Promise(resolve => setTimeout(resolve, 50));
      level = value;
      tick = x = 0;
    };
  }, 600);
}
</script>`;
  writeFileSync(path.join(build, "serve.mjs"), page(true, script));
  const runtime = "validator-browser";
  const runner = new CrossplaneRunner({ runsRoot: runsDir, runDir: path.join(runsDir, runId), runtime,
    images: { [runtime]: "tf4/agent-validator-browser:0.1.0" }, pollMs: 1000 });
  const scenario = (id: string, expectedX: number) => ({ id, steps: [
    { loadLevel: 2, advance: { ticks: 0, keys: [] }, state: [{ field: "tick", equals: 0 }, { field: "level", equals: 2 }] },
    { advance: { ticks: 3, keys: ["Right"] }, state: [{ field: "tick", equals: 3 }, { field: "x", minDelta: expectedX }] },
  ] });
  const probes = [{
    id: "right-cut", steps: [
      { op: "position", args: { room: 3 }, expect: { room: 3 } },
      { op: "cut", args: "right", expect: { room: 4 } },
    ],
  }, {
    id: "wrong-cut", steps: [
      { op: "position", args: { room: 3 }, expect: { room: 3 } },
      { op: "cut", args: "right", expect: { room: 5 } },
    ],
  }];
  const { result } = await runner.execute({ label: "fixed-tick", runtime, prompt: "fixture", budget: 1, copies: { build },
    timeoutSeconds: 60, task: { scenarioIds: ["right", "wrong", "cuts"], frameProbes: { cuts: probes },
      validate: { build: { cmd: "node", args: ["-e", "0"] },
        serve: { cmd: "node", args: ["serve.mjs"], port: 4391 }, entry: "/", scenarios: [scenario("right", 6), scenario("wrong", 7), { id: "cuts", steps: [] }] } } });
  assert.equal(result.passed, false);
  assert.deepEqual(result.perScenario, { right: { passed: true, failures: [] },
    wrong: { passed: false, failures: ['Scenario wrong step 2: state.x was 6 (before: 0), expected {"minDelta":7}.'] },
    cuts: { passed: false, failures: ["Scenario cuts: probe wrong-cut failed at step 2."] } });
});

test("composition waits until a delayed canvas actually renders", { skip: !enabled, timeout: 90_000 }, async () => {
  const runDir = path.join(runsDir, `delayed-canvas-${Date.now()}`);
  const build = path.join(runDir, "build");
  const salvaged = path.join(runDir, "salvaged");
  mkdirSync(build, { recursive: true });
  mkdirSync(salvaged);
  writeFileSync(path.join(salvaged, "tile.png"), png(8, 8, 255));
  writeFileSync(path.join(salvaged, "art.json"), JSON.stringify({ frames: [{ id: "tile", png: "salvaged/tile.png" }] }));
  writeFileSync(path.join(salvaged, "levels.json"), JSON.stringify({ nodes: [{ data: { tiles: [[1]] } }] }));
  writeFileSync(path.join(salvaged, "composition.json"), JSON.stringify({
    grid: { screenWidth: 8, screenHeight: 8, originX: 0, originY: 0, tileWidth: 8, tileHeight: 8 },
    pieces: [{ id: "1", layers: [{ frameId: "tile", dx: 0, dy: 0, layer: 0, mask: "sta" }] }],
  }));
  writeFileSync(path.join(build, "serve.mjs"), page(true, `<canvas width="8" height="8"></canvas><script>
setTimeout(() => {
  const context = document.querySelector("canvas").getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, 8, 8);
}, 2200);
</script>`));
  const blocks = new CrossplaneBlocks({ runsRoot: runsDir, runDir, runtime: "validator-browser",
    images: { "validator-browser": "tf4/agent-validator-browser:0.1.0" }, pollMs: 1000 });
  const references = path.join(runDir, "references");
  mkdirSync(references);
  const reference = new PNG({ width: 16, height: 16 });
  reference.data.fill(255);
  const file = "independent.png", bytes = PNG.sync.write(reference);
  writeFileSync(path.join(references, file), bytes);
  const exactReference = new PNG({ width: 8, height: 8 });
  exactReference.data.fill(255);
  exactReference.data[0] = 20;
  const exactFile = "different.png", exactBytes = PNG.sync.write(exactReference);
  writeFileSync(path.join(references, exactFile), exactBytes);
  const verdict = await blocks.validate({ label: "compose", buildDir: build, salvagedDir: salvaged, references, outDir: path.join(runDir, "evidence"),
    scenarioIds: ["delayed", "independent", "coarse-only-match", "wrong-native-size"], validate: { build: { cmd: "node", args: ["-e", "0"] },
      serve: { cmd: "node", args: ["serve.mjs"], port: 4391 }, entry: "/",
      scenarios: [{ id: "delayed", steps: [], composite: { canvas: "canvas", room: "first", maxMismatch: 0.25 } },
        { id: "independent", steps: [], composite: { canvas: "canvas", room: "first", maxMismatch: 0, nativePixels: true,
          comparisonGrid: { width: 8, height: 8 }, reference: { file, sha256: createHash("sha256").update(bytes).digest("hex") } } },
        { id: "coarse-only-match", steps: [], composite: { canvas: "canvas", room: "first", maxMismatch: 0, maxNativeMismatch: 0,
          comparisonGrid: { width: 1, height: 1 }, reference: { file: exactFile, sha256: createHash("sha256").update(exactBytes).digest("hex") } } },
        { id: "wrong-native-size", steps: [], composite: { canvas: "canvas", room: "first", maxMismatch: 0, maxNativeMismatch: 0,
          comparisonGrid: { width: 8, height: 8 }, reference: { file, sha256: createHash("sha256").update(bytes).digest("hex") } } }] } });
  assert.deepEqual(verdict.perScenario.delayed, { passed: true, failures: [], score: 0 });
  assert.deepEqual(verdict.perScenario.independent, { passed: true, failures: [], score: 0 });
  assert.equal(verdict.perScenario["coarse-only-match"]?.score, 0);
  assert.equal(verdict.perScenario["coarse-only-match"]?.nativeScore, 0.015625);
  assert.equal(verdict.perScenario["coarse-only-match"]?.passed, false);
  assert.match(verdict.perScenario["wrong-native-size"]?.failures.join() ?? "", /Canvas is 8×8; expected native size 16×16/);
});

test("Stagehand runs its target in a credential-free sidecar with a separate process namespace", { skip: !enabled, timeout: 90_000 }, async () => {
  const runId = `stagehand-${Date.now()}`, secretName = `${runId}-empty`;
  const kubectl = (...args: string[]) => execFileSync("kubectl", ["--context", "kind-tf4", "-n", "tf4", ...args], { encoding: "utf8" });
  const build = path.join(tempDir("stagehand-target"), "build");
  mkdirSync(build);
  writeFileSync(path.join(build, "serve.mjs"), page(true));
  kubectl("create", "secret", "generic", secretName);
  try {
    const runtime = "controller-browser", image = "tf4/agent-controller-browser:0.1.0";
    const runner = new CrossplaneRunner({ runsRoot: runsDir, runDir: path.join(runsDir, runId), runtime, images: { [runtime]: image }, pollMs: 1000, secretName });
    await assert.rejects(runner.execute({ label: "stagehand", runtime, controllerMode: "stagehand", prompt: "fixture", budget: 1,
      copies: { build }, timeoutSeconds: 30, task: { validate: { build: { cmd: "node", args: ["-e", "0"] },
        serve: { cmd: "node", args: ["serve.mjs"], port: 4391 }, entry: "/", scenarios: [] }, control: { mode: "stagehand" } } }), /ended Failed without result.json/);
    const jobName = `tf4-${runId}-001-job`;
    assert.match(kubectl("logs", `job/${jobName}`, "-c", "agent"), /Stagehand requires the LLM Secret/);
    const { spec } = JSON.parse(kubectl("get", "job", jobName, "-o", "json")).spec.template;
    assert.equal(spec.shareProcessNamespace, false);
    assert.equal(spec.automountServiceAccountToken, false);
    assert.deepEqual(spec.containers[0].envFrom, [{ secretRef: { name: secretName } }]);
    assert.equal(spec.initContainers[0].name, "target");
    assert.equal(spec.initContainers[0].restartPolicy, "Always");
    assert.ok(!spec.initContainers[0].envFrom);
    assert.deepEqual(spec.initContainers[0].volumeMounts, [
      { name: "input", mountPath: "/work/input", readOnly: true },
      { name: "target-scratch", mountPath: "/tmp" },
    ]);
    assert.deepEqual(spec.volumes.find((volume: { name: string }) => volume.name === "target-scratch"),
      { name: "target-scratch", emptyDir: { sizeLimit: "4Gi" } });
  } finally { kubectl("delete", "secret", secretName); }
});
