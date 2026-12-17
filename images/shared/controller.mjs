// Implements controller.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
// controller-browser: ADVISORY ONLY. Explores the served build and writes structured feedback.json for the next
// convert prompt. The engine never uses it for pass/fail. mode "scripted" needs no LLM; "stagehand" uses the model.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ab, attribute, capture, sleep, validate, waitForServer } from "./browser-run.mjs";
import { dirs, readTask, selectModel, writeOutputs } from "./contract.mjs";
import { startTarget, targetUrl } from "./target-process.mjs";
import { runBrowserWorkflow } from "./browser-workflow.mjs";

const startedAt = new Date().toISOString();
const task = readTask();
const out = dirs.output;
mkdirSync(out, { recursive: true });
if (process.env.TF4_RUNTIME === "legacy-browser") {
  const { legacySession } = await import("./legacy-session.mjs");
  await legacySession(task);
  process.exit(0);
}
if (task.kind === "spider-baseline") {
  const { crawlWithChromium } = await import("./parity-spider.mjs");
  const evidence = await crawlWithChromium(task.plan, process.env.CHROMIUM_PATH);
  const { har, ...structure } = evidence;
  const passed = structure.pages.some(page => page.dom);
  writeFileSync(path.join(out, "baseline.har"), JSON.stringify(har));
  writeFileSync(path.join(out, "baseline-structure.json"), JSON.stringify(structure));
  writeOutputs({ status: passed ? "completed" : "failed", summary: passed ? "Baseline recorded." : "Baseline unavailable.",
    receipt: { runtime: "controller-browser", model: "none", usage: { input: 0, cached: 0, output: 0 },
      startedAt, finishedAt: new Date().toISOString() } });
  process.exit(passed ? 0 : 1);
}
if (task.kind === "capture-candidate") {
  const { captureCandidate } = await import("./interactive-parity.mjs");
  const evidence = await captureCandidate(task).catch(() => null);
  writeOutputs({ status: evidence ? "completed" : "failed", summary: evidence ? "Candidate screen checked." : "Candidate screen unavailable.",
    receipt: { runtime: "controller-browser", model: "none", usage: { input: 0, cached: 0, output: 0 }, startedAt, finishedAt: new Date().toISOString() } });
  writeFileSync(path.join(out, "screen.json"), JSON.stringify(evidence));
  process.exit(evidence ? 0 : 1);
}
const feedback = [];
const spec = task.validate;
const statusSelector = task.control?.statusSelector ?? "#game-status";
const attrs = [...new Set(spec.scenarios.flatMap(item => (item.steps ?? []).flatMap(step => (step.expect ?? []).filter(e => e.selector === statusSelector).map(e => e.attr))))];

async function serveBuild(fn) {
  let server;
  try { server = startTarget(spec); }
  catch (error) { feedback.push({ issue: "The build command fails.", evidence: { observed: { error: error.message } }, suggestion: "Fix the build so that it exits 0." }); return; }
  const url = targetUrl(spec);
  try { await waitForServer(url, server); await fn(url); }
  finally { server.kill("SIGTERM"); try { ab("close", "--all"); } catch { /* closed */ } }
}

const sample = () => Object.fromEntries(attrs.map(name => [name, attribute(statusSelector, name)]));
async function trace(label, key, holdMs) {
  const samples = [sample()];
  ab("keydown", key);
  const end = Date.now() + holdMs;
  while (Date.now() < end) { await sleep(120); samples.push(sample()); }
  ab("keyup", key);
  await sleep(300); samples.push(sample());
  const shot = `${label}.png`;
  capture(path.join(out, shot));
  return { samples, shot };
}
const changed = (samples, name) => new Set(samples.map(item => item[name])).size > 1;

async function scripted() {
  const verdict = await validate({ ...task, kind: "validate", scenarioIds: task.scenarioIds ?? spec.scenarios.map(item => item.id) }, out);
  for (const failure of verdict.failures) feedback.push({ issue: failure.slice(0, 300), evidence: { screenshot: `${failure.match(/Scenario ([\w-]+)/)?.[1] ?? "walk-run"}.png`, observed: { compositeScore: verdict.compositeScore } }, suggestion: "Make the observed state match the scenario expectation; use the salvaged data rather than invented values." });
  await serveBuild(async url => {
    ab("open", url); await sleep(1000);
    const walk = await trace("explore-walk", "ArrowRight", 1500);
    if (attrs.length && !changed(walk.samples, attrs.find(name => /x$/.test(name)) ?? attrs[0])) feedback.push({ issue: "Holding ArrowRight does not change the hero position attribute.", evidence: { screenshot: walk.shot, observed: { samples: walk.samples.slice(0, 6) } }, suggestion: "Drive the hero position from the salvaged walk and run constants." });
    const frame = attrs.find(name => /frame/.test(name));
    if (frame && !changed(walk.samples, frame)) feedback.push({ issue: `${frame} stays constant while walking, so the hero is not animated.`, evidence: { screenshot: walk.shot, observed: { [frame]: walk.samples[0]?.[frame] } }, suggestion: "Step through the salvaged animation sequence frames while moving." });
    const jump = await trace("explore-jump", "ArrowUp", 200);
    const motion = attrs.find(name => /motion/.test(name));
    if (motion && !changed(jump.samples, motion)) feedback.push({ issue: `${motion} never changes after ArrowUp, so jumping is not simulated.`, evidence: { screenshot: jump.shot, observed: { samples: jump.samples.slice(0, 6) } }, suggestion: "Simulate the salvaged jump arc and expose airborne/grounded state." });
  });
}

async function stagehand(model) {
  const url = targetUrl(spec);
  await waitForServer(url, undefined, 150_000);
  const { CODEX_API_KEY, CODEX_BASE_URL } = process.env;
  for (const key of ["CODEX_MODEL", "CODEX_SECONDARY_MODEL", "CODEX_API_KEY", "CODEX_BASE_URL"]) delete process.env[key];
  const credentials = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("TF4_WORKFLOW_")));
  for (const key of Object.keys(credentials)) delete process.env[key];
  const { Stagehand, localBrowser } = await import("@browserbasehq/stagehand");
  if (task.workflow) {
    const browser = await localBrowser.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
      headless: !process.env.DISPLAY, chromiumSandbox: false });
    try {
      const stage = await Stagehand.create({ browser, logging: { level: "off" } });
      try {
        const checks = await runBrowserWorkflow(browser.context, task.workflow, out, credentials);
        writeFileSync(path.join(out, "workflow.json"), JSON.stringify(checks, null, 2));
      } finally { await stage.close(); }
    } finally { await browser.close(); }
    return { input: 0, output: 0 };
  }
  if (!model || !CODEX_API_KEY || !CODEX_BASE_URL) throw new Error("Stagehand requires the LLM Secret.");
  const { z } = await import("zod");
  const stage = new Stagehand({ env: "LOCAL", verbose: 0, model: { modelName: `openai/${model}`, apiKey: CODEX_API_KEY, baseURL: CODEX_BASE_URL },
    localBrowserLaunchOptions: { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", headless: !process.env.DISPLAY, args: ["--no-sandbox", "--disable-dev-shm-usage"] } });
  await stage.init();
  try {
    const page = stage.context.pages()[0];
    await page.goto(url);
    for (const [index, goal] of (task.control?.goals ?? []).entries()) {
      await stage.act(goal).catch(() => undefined);
      const shot = `explore-${index}.png`;
      await page.screenshot({ path: path.join(out, shot) });
      const found = await stage.extract(`You are reviewing a browser game build. Goal: ${goal}. Report concrete visible problems compared with the reference description: ${task.control?.reference ?? "the composed reference room"}. Give each problem an issue, observed values you can see, and one actionable suggestion. Return an empty list when nothing is wrong.`,
        z.object({ issues: z.array(z.object({ issue: z.string(), observed: z.string(), suggestion: z.string() })) }));
      for (const item of found.issues) feedback.push({ issue: item.issue, evidence: { screenshot: shot, observed: { text: item.observed } }, suggestion: item.suggestion });
    }
    const metrics = await stage.metrics;
    return { input: metrics?.totalPromptTokens ?? 0, output: metrics?.totalCompletionTokens ?? 0 };
  } finally { await stage.close(); }
}

let usage = { input: 0, output: 0 };
const mode = task.control?.mode ?? "scripted";
const model = mode === "stagehand" && !task.workflow ? selectModel(task.modelSlot) : "none";
if (mode === "stagehand") usage = await stagehand(model); else await scripted();
writeFileSync(`${out}/feedback.json`, JSON.stringify(feedback, null, 2));
writeOutputs({ status: "completed", summary: `${feedback.length} advisory findings (${mode})`, receipt: { runtime: "controller-browser", model, usage: { input: usage.input, cached: 0, output: usage.output }, startedAt, finishedAt: new Date().toISOString() } });
process.exit(0);
