// Implements helpers.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { stringify } from "yaml";

/** Defines temp Dir. */
export const tempDir = (prefix: string) => mkdtempSync(path.join(tmpdir(), `tf4-${prefix}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

/** Returns png. */
export function png(width: number, height: number, fill = 7) {
  const crc = (buffer: Buffer) => { let c = ~0; for (const byte of buffer) { c ^= byte; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (~c) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length); return out; };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8;
  const raw = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width, fill)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A neutral fake source repository with two declared source files. */
export function fakeSource() {
  const dir = tempDir("source");
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(path.join(dir, "SRC"));
  writeFileSync(path.join(dir, "SRC/GFX.BIN"), Buffer.alloc(64, 1));
  writeFileSync(path.join(dir, "SRC/PHYS.ASM"), "walk 3\njump 9\nfall 2\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "base");
  return { dir, commit: git(dir, "rev-parse", "HEAD") };
}

/** Defines fake Playbook. */
export const fakePlaybook = {
  id: "fake-game", title: "Fake game",
  salvage: { categories: [
    { id: "art", kind: "images", required: true, output: "salvaged/art.json", prompt: "decode art", check: "images" },
    { id: "gameplay", kind: "records", required: true, output: "salvaged/gameplay.json", prompt: "decode rules", check: "records" },
  ] },
  convert: { slices: [{ id: "s1", scope: "move right", dependsOn: [], consumes: ["art", "gameplay"], writeScopes: ["web/**"], scenarios: ["walk"] }] },
  validate: { build: { cmd: "node", args: ["-e", "0"] }, serve: { cmd: "node", args: ["web/serve.mjs"], port: 4391 }, entry: "/",
    scenarios: [{ id: "walk", steps: [{ press: { key: "ArrowRight", holdMs: 50 }, expect: [{ selector: "#s", attr: "data-x", min: 5 }] }] }] },
  loop: { maxConvertIterations: 3 }, budgets: { perTurnRawTokens: 1000, perRunRawTokens: 100000 },
  assetPolicy: { default: "original-recreation" },
};

/** Write Fixture Files. */
export function writeFixtureFiles(source: { dir: string; commit: string }, targetRepo: string) {
  const dir = tempDir("config");
  const project = { name: "fake", source: { repo: source.dir, commit: source.commit }, target: { repo: targetRepo, branch: "main" },
    salvage: { sources: { art: ["SRC/GFX.BIN"], gameplay: ["SRC/PHYS.ASM"] } } };
  const projectFile = path.join(dir, "project.yaml"), playbookFile = path.join(dir, "playbook.yaml");
  writeFileSync(projectFile, stringify(project)); writeFileSync(playbookFile, stringify(fakePlaybook));
  return { projectFile, playbookFile, dir };
}

/** Defines page. */
export const page = (works: boolean, canvas = "") => `import http from "node:http";
const html = ${JSON.stringify(`<!doctype html>${canvas}<div id="s" data-x="0"></div><script>addEventListener("keydown",e=>{ if(${works}) document.getElementById("s").dataset.x="10"; });</script>`)};
http.createServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end(html); }).listen(Number(process.env.PORT), "127.0.0.1");
`;

import { cp as copy } from "node:fs/promises";
import { createHash } from "node:crypto";
import { FakeAgent, type AgentTurn } from "../src/agents/agent.ts";

/** Fake agent for the fake playbook: bad gameplay citation first, broken page first. */
export function fakeGameAgent(options: { shipMedia?: boolean } = {}) {
  const bytes = png(2, 3);
  return new FakeAgent(async (turn: AgentTurn) => {
    const write = async (file: string, content: string | Buffer) => { await mkdir(path.dirname(path.join(turn.cwd, file)), { recursive: true }); await writeFile(path.join(turn.cwd, file), content); };
    const attempt = Number(turn.label.split("-").at(-1));
    if (turn.label.startsWith("salvage-art")) {
      await write("salvaged/art/f1.png", bytes);
      await write("salvaged/art.json", JSON.stringify({ kind: "images", frames: [{ id: "f1", png: "salvaged/art/f1.png", width: 2, height: 3, anchorX: 0, anchorY: 0, palette: ["#000000"],
        sha256: createHash("sha256").update(bytes).digest("hex"), citation: { path: "SRC/GFX.BIN", offset: 0, length: 16 } }] }));
    } else if (turn.label.startsWith("salvage-gameplay")) {
      await write("salvaged/gameplay.json", JSON.stringify({ kind: "records", rules: { walk: { value: 3, unit: "px", citation: { path: "SRC/PHYS.ASM", line: attempt === 0 ? 99 : 1 } } } }));
    } else if (turn.label.startsWith("convert-")) {
      await write("web/serve.mjs", page(attempt > 0));
      if (options.shipMedia) await copy(path.join(turn.cwd, "salvaged/art/f1.png"), path.join(turn.cwd, "web/hero.png"));
    }
    return "done";
  });
}

import type { BrowserBlocks, Feedback, Verdict } from "../src/blocks/browser.ts";
import { readFileSync as readText } from "node:fs";

/** In-process stand-in for the browser blocks: the verdict depends only on the built page; controller feedback is recorded but inert. */
export function fakeBlocks() {
  const calls = { validate: 0, control: 0, feedbackSeen: [] as Feedback[][] };
  const blocks: BrowserBlocks = {
    async validate(input): Promise<Verdict> {
      calls.validate++;
      mkdirSync(input.outDir, { recursive: true });
      writeFileSync(path.join(input.outDir, `${input.scenarioIds[0]}.png`), png(2, 2));
      const ok = readText(path.join(input.buildDir, "web/serve.mjs"), "utf8").includes("if(true)");
      return { passed: ok, perScenario: { [input.scenarioIds[0]!]: { passed: ok, failures: ok ? [] : ["Scenario walk step 1: #s[data-x] was \"0\", expected {\"min\":5}."] } }, compositeScore: null,
        failures: ok ? [] : ["Scenario walk step 1: #s[data-x] was \"0\", expected {\"min\":5}."] };
    },
    async control() { calls.control++; const feedback: Feedback[] = [{ issue: "hero never moves", evidence: { observed: { x: 0 } }, suggestion: "update data-x on keydown" }]; calls.feedbackSeen.push(feedback); return feedback; },
    async contactSheet(input) { writeFileSync(input.outFile, png(2, 2)); },
  };
  return { blocks, calls };
}
