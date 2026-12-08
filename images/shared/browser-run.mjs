// Implements browser run.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
// validator-browser: the only pass/fail authority. Serves the build inside the container, runs the playbook's
// deterministic scenarios with agent-browser (allowed domains: the loopback build only) and writes a verdict.
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { compareImages, compareNativePixels, normalizeImages, readPinnedReference } from "./compare.mjs";
import { composeRoom } from "./compose.mjs";
import { dirs } from "./contract.mjs";
import { measureLookAndFeel } from "./look-and-feel.mjs";
import { startTarget, targetEnv, targetUrl } from "./target-process.mjs";

/** Defines sleep. */
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const browserEnv = { ...targetEnv(), AGENT_BROWSER_EXECUTABLE_PATH: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  AGENT_BROWSER_ARGS: "--no-sandbox,--disable-dev-shm-usage,--use-gl=angle,--use-angle=swiftshader", AGENT_BROWSER_ALLOWED_DOMAINS: "127.0.0.1,localhost",
  AGENT_BROWSER_NO_VERSION_CHECK: "1", HOME: "/tmp" };
const browserCommand = (args, timeout, env = browserEnv) => execFileSync("agent-browser", args, { env, encoding: "utf8", maxBuffer: 64_000_000, timeout }).trim();
/** Defines ab. */
export const ab = (...args) => browserCommand(args, 60_000);

/** Returns look And Feel. */
export async function lookAndFeel(task, out) {
  const local = task.validate;
  const target = local ? targetUrl(local) : task.target;
  const server = local ? startTarget(local) : undefined;
  try {
    if (server) await waitForServer(target, server);
    const domains = [task.legacy, target].map(url => new URL(url).hostname).join(",");
    return measureLookAndFeel((...args) => browserCommand(args, 20_000, { ...browserEnv, AGENT_BROWSER_ALLOWED_DOMAINS: domains }),
      task.legacy, target, out);
  } finally { server?.kill("SIGTERM"); }
}

/** Wait For Server. */
export async function waitForServer(url, child, timeoutMs = 20_000) {
  let launchError;
  const onError = error => { launchError = error; };
  child?.once("error", onError);
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (launchError) throw launchError;
      if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error(`The serve command exited with code ${child.exitCode ?? child.signalCode}.`);
      try { if ((await fetch(url, { signal: globalThis.AbortSignal.timeout(1000) })).ok) return; } catch { /* not listening yet */ }
      await sleep(200);
    }
    throw new Error(`The served build did not answer at ${url} within ${timeoutMs / 1000} s.`);
  } finally { child?.removeListener("error", onError); }
}

/** Defines attribute. */
export const attribute = (selector, name) => { try { return ab("get", "attr", selector, name) || null; } catch { return null; } };
const canvasPng = (selector, timeout) => {
  const raw = browserCommand(["eval", `(() => { const canvas = document.querySelector(${JSON.stringify(selector)}); return canvas instanceof HTMLCanvasElement ? canvas.toDataURL("image/png") : ""; })()`], timeout).replace(/^"|"$/g, "");
  const prefix = "data:image/png;base64,";
  return raw.startsWith(prefix) ? Buffer.from(raw.slice(prefix.length), "base64") : null;
};
// Scenario evidence must not block the parity verdict.
/** Capture. */
export function capture(file, selector = "canvas") {
  try {
    const png = canvasPng(selector, 10_000);
    if (png) { writeFileSync(file, png); return file; }
  } catch { /* fall back to a page screenshot */ }
  try { browserCommand(["screenshot", file], 10_000); return file; } catch { return null; }
}
const written = (out, name, image) => { writeFileSync(path.join(out, name), PNG.sync.write(image)); return name; };

async function firstRenderedFrame(selector) {
  const deadline = Date.now() + 20_000;
  do {
    const png = canvasPng(selector, Math.max(1, deadline - Date.now()));
    if (png) {
      const frame = PNG.sync.read(png);
      if (frame.data.some((value, index, data) => index % 4 !== 3 && value > 0 && data[index | 3] > 0)) return frame;
    }
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Canvas ${selector} did not render a nonblank frame within 20 s.`);
}

function frameState(step) {
  ab("storage", "session", "set", "tf4-frame-step", JSON.stringify({ ...step.advance, loadLevel: step.loadLevel }));
  const raw = browserCommand(["eval", `(() => {
    if (typeof window.__GET_STATE__ !== "function" || typeof window.__STEP_FRAME__ !== "function") return null;
    const { keys, ticks, loadLevel } = JSON.parse(sessionStorage.getItem("tf4-frame-step"));
    sessionStorage.removeItem("tf4-frame-step");
    const before = structuredClone(window.__GET_STATE__());
    return (async () => {
      if (loadLevel !== undefined) {
        if (typeof window.__LOAD_LEVEL__ !== "function") return { missingLevelHook: true };
        await window.__LOAD_LEVEL__(loadLevel);
      }
      for (let tick = 0; tick < ticks; tick++) window.__STEP_FRAME__({ keys });
      return { before, after: window.__GET_STATE__() };
    })();
  })()`], 10_000);
  const result = JSON.parse(raw);
  if (!result) return ["target must expose __STEP_FRAME__ and __GET_STATE__"];
  if (result.missingLevelHook) return ["target must expose __LOAD_LEVEL__"];
  return step.state.flatMap(({ field, equals, min, max, minDelta, delta: exactDelta }) => {
    const actual = result.after && Object.hasOwn(result.after, field) ? result.after[field] : undefined;
    const before = result.before && Object.hasOwn(result.before, field) ? result.before[field] : undefined;
    const delta = typeof actual === "number" && typeof before === "number" ? actual - before : Number.NaN;
    if (actual !== undefined && (equals === undefined || actual === equals) &&
        (min === undefined || (typeof actual === "number" && actual >= min)) &&
        (max === undefined || (typeof actual === "number" && actual <= max)) &&
        (minDelta === undefined || (minDelta >= 0 ? delta >= minDelta : delta <= minDelta)) &&
        (exactDelta === undefined || delta === exactDelta)) return [];
    return [`state.${field} was ${JSON.stringify(actual)} (before: ${JSON.stringify(before)}), expected ${JSON.stringify({ equals, min, max, minDelta, delta: exactDelta })}`];
  });
}

async function waitForFrameHooks() {
  const deadline = Date.now() + 2500;
  do {
    if (browserCommand(["eval", 'typeof window.__GET_STATE__ === "function" && typeof window.__STEP_FRAME__ === "function"'], 2500) === "true") return;
    await sleep(60);
  } while (Date.now() < deadline);
}

/** Run Frame Probes. */
export function runFrameProbes(probes) {
  ab("storage", "session", "set", "tf4-frame-probes", JSON.stringify(probes));
  return JSON.parse(ab("eval", `(async () => {
    const probes = JSON.parse(sessionStorage.getItem("tf4-frame-probes"));
    sessionStorage.removeItem("tf4-frame-probes");
    const actions = {
      load: n => window.__LOAD_LEVEL__(n),
      position: state => window.__POSITION_ROOM__(state),
      cut: direction => window.__CUT_ROOM__(direction),
      step: ({ keys, ticks }) => {
        for (let i = 0; i < ticks; i++) window.__STEP_FRAME__({ keys });
        return window.__GET_STATE__();
      },
    };
    const receipts = [];
    for (const { id, steps } of probes) {
      let failure;
      for (const [index, { op, args, expect }] of steps.entries()) {
        let actual;
        try { if (Object.hasOwn(actions, op)) actual = await actions[op](args); }
        catch { /* reported as a failed probe */ }
        if (!actual || (expect && !Object.entries(expect).every(([key, value]) => actual[key] === value))) {
          failure = { id, passed: false, step: index + 1, actual };
          break;
        }
      }
      receipts.push(failure ?? { id, passed: true });
    }
    return receipts;
  })()`));
}

/** Validate. */
export async function validate(task, out) {
  const { validate: spec, scenarioIds } = task;
  const verdict = { passed: false, perScenario: {}, compositeScore: null, failures: [] };
  let server;
  const url = targetUrl(spec);
  try {
    server = startTarget(spec);
    await waitForServer(url, server);
    for (const scenario of spec.scenarios.filter(item => scenarioIds.includes(item.id))) {
      const result = { passed: true, failures: [] };
      verdict.perScenario[scenario.id] = result;
      const scenarioUrl = new URL(url);
      const probes = task.frameProbes?.[scenario.id];
      const manual = probes || scenario.steps?.some(step => step.advance);
      if (manual) scenarioUrl.searchParams.set("tf4-step", "1");
      ab("open", scenarioUrl.href);
      if (manual) await waitForFrameHooks();
      if (probes) {
        const receipts = [];
        for (let start = 0; start < probes.length; start += 64) receipts.push(...runFrameProbes(probes.slice(start, start + 64)));
        writeFileSync(path.join(out, `${scenario.id}.json`), JSON.stringify(receipts, null, 2));
        for (const receipt of receipts) if (!receipt.passed)
          result.failures.push(`Scenario ${scenario.id}: probe ${receipt.id} failed at step ${receipt.step}.`);
      }
      let stepNumber = 0;
      for (const step of scenario.steps ?? []) {
        stepNumber++;
        if (step.advance) {
          try { result.failures.push(...frameState(step).map(failure => `Scenario ${scenario.id} step ${stepNumber}: ${failure}.`)); }
          catch (error) { result.failures.push(`Scenario ${scenario.id} step ${stepNumber}: could not advance or read target state: ${error.message}`); }
          continue;
        }
        const before = new Map();
        for (const expected of step.expect) if (expected.minDelta !== undefined || expected.changed)
          before.set(expected, attribute(expected.selector, expected.attr));
        if (step.press) {
          ab("keydown", step.press.key);
          await sleep(step.press.holdMs ?? 50);
          ab("keyup", step.press.key);
        }
        for (const expected of step.expect) {
          const deadline = Date.now() + 2500;
          let actual = null, matched = false;
          for (;;) {
            actual = attribute(expected.selector, expected.attr);
            const value = actual === null ? Number.NaN : Number(actual);
            const original = before.get(expected);
            const delta = value - (original == null ? Number.NaN : Number(original));
            matched = actual !== null && (expected.equals === undefined || actual === expected.equals) && (expected.min === undefined || value >= expected.min) &&
              (!expected.changed || (original != null && actual !== original)) &&
              (expected.max === undefined || value <= expected.max) && (expected.minDelta === undefined || (expected.minDelta >= 0 ? delta >= expected.minDelta : delta <= expected.minDelta));
            if (matched || Date.now() >= deadline) break;
            await sleep(60);
          }
          if (!matched) result.failures.push(`Scenario ${scenario.id} step ${stepNumber}: ${expected.selector}[${expected.attr}] was ${JSON.stringify(actual)}, expected ${JSON.stringify({ equals: expected.equals, changed: expected.changed, min: expected.min, max: expected.max, minDelta: expected.minDelta })}.`);
        }
      }
      if (scenario.composite) {
        const { canvas, room, overlays, nativePixels, maxMismatch, maxNativeMismatch, comparisonGrid, reference: pinned } = scenario.composite;
        try {
          const frame = await firstRenderedFrame(canvas);
          const reference = pinned ? readPinnedReference(path.join(dirs.input, "references"), pinned) : composeRoom(dirs.input, room, overlays);
          const exact = maxNativeMismatch === undefined ? undefined : compareNativePixels(reference, frame);
          const [expected, actual] = comparisonGrid ? normalizeImages(reference, frame, comparisonGrid) : [reference, frame];
          const cmp = (nativePixels ? compareNativePixels : compareImages)(expected, actual);
          written(out, `${scenario.id}-reference.png`, expected);
          written(out, `${scenario.id}-game.png`, actual);
          written(out, `${scenario.id}-diff.png`, cmp.diff);
          result.score = Number(cmp.mismatch.toFixed(6));
          verdict.compositeScore = Math.max(verdict.compositeScore ?? 0, result.score);
          if (cmp.mismatch > maxMismatch) result.failures.push(`Scenario ${scenario.id}: mismatch ${cmp.mismatch.toFixed(6)} over ${cmp.contentCells} content cells, allowed ${maxMismatch}; see ${scenario.id}-diff.png.`);
          if (exact && maxNativeMismatch !== undefined) {
            result.nativeScore = Number(exact.mismatch.toFixed(6));
            if (comparisonGrid && (comparisonGrid.width !== reference.width || comparisonGrid.height !== reference.height)) {
              written(out, `${scenario.id}-native-reference.png`, reference);
              written(out, `${scenario.id}-native-game.png`, frame);
            }
            written(out, `${scenario.id}-native-diff.png`, exact.diff);
            if (exact.mismatch > maxNativeMismatch) result.failures.push(`Scenario ${scenario.id}: native mismatch ${result.nativeScore} over ${exact.contentCells} content pixels, allowed ${maxNativeMismatch}; see ${scenario.id}-native-diff.png.`);
          }
        } catch (error) { result.failures.push(`Scenario ${scenario.id}: ${error.message}`); }
      }
      capture(path.join(out, `${scenario.id}.png`), scenario.composite?.canvas);
      result.passed = result.failures.length === 0;
      verdict.failures.push(...result.failures);
    }
  } catch (error) { verdict.failures.push(error instanceof Error ? error.message : String(error)); }
  finally { if (server) { server.kill("SIGTERM"); try { ab("close", "--all"); } catch { /* browser already closed */ } } }
  verdict.passed = verdict.failures.length === 0 && Object.keys(verdict.perScenario).length > 0;
  return verdict;
}

// The sheet is served from a child process: agent-browser calls are synchronous and would block an in-process server.
const sheetServer = `const http=require("node:http"),fs=require("node:fs"),path=require("node:path");const root=process.argv[1];
http.createServer((q,s)=>{try{const p=decodeURIComponent((q.url||"/").split("?")[0]).replace(/^\\/$/,"/contact-sheet.html");
s.setHeader("content-type",p.endsWith(".png")?"image/png":"text/html");s.end(fs.readFileSync(path.join(root,p)));}catch{s.statusCode=404;s.end();}}).listen(4999,"127.0.0.1");`;

/** Returns contact Sheet. */
export async function contactSheet(out) {
  const server = spawn(process.execPath, ["-e", sheetServer, `${dirs.input}/sheet`], { stdio: "ignore" });
  try {
    await waitForServer("http://127.0.0.1:4999/", server);
    ab("open", "http://127.0.0.1:4999/"); await sleep(1500);
    // A full-page capture of a very tall sheet can exceed the CDP timeout; the HTML sheet stays authoritative.
    try { ab("screenshot", "--full", path.join(out, "contact-sheet.png")); }
    catch { try { ab("screenshot", path.join(out, "contact-sheet.png")); } catch { return { passed: true, warning: "contact-sheet screenshot unavailable" }; } }
  } finally { server.kill("SIGTERM"); try { ab("close", "--all"); } catch { /* ignore */ } }
  return { passed: true };
}
