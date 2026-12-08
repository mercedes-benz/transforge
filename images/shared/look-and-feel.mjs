// Implements look and feel.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";

function similarity(a, b) {
  if (a.width !== b.width || a.height !== b.height || !a.width || !a.height) return 0;
  let sum = 0, windows = 0;
  const grey = (data, i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  for (let y = 0; y < a.height; y += 8) for (let x = 0; x < a.width; x += 8) {
    let n = 0, mx = 0, my = 0, xx = 0, yy = 0, xy = 0;
    for (let row = y; row < Math.min(y + 8, a.height); row++) {
      for (let col = x; col < Math.min(x + 8, a.width); col++) {
        const i = (row * a.width + col) * 4, u = grey(a.data, i), v = grey(b.data, i);
        n++; mx += u; my += v; xx += u * u; yy += v * v; xy += u * v;
      }
    }
    mx /= n; my /= n;
    const c1 = 6.5025, c2 = 58.5225;
    sum += ((2 * mx * my + c1) * (2 * (xy / n - mx * my) + c2)) /
      ((mx * mx + my * my + c1) * (xx / n - mx * mx + yy / n - my * my + c2));
    windows++;
  }
  return Math.min(1, Math.max(0, sum / windows));
}

/** Compare Look And Feel. */
export function compareLookAndFeel(baseline, candidate, minimum = { ssim: 0.92, dom: 0.95, cssLayout: 0.9 }) {
  const count = Math.max(baseline.nodes.length, candidate.nodes.length);
  let dom = 0, layout = 0;
  for (const [index, a] of baseline.nodes.entries()) {
    const b = candidate.nodes[index];
    if (b && a.tag === b.tag && a.parent === b.parent && a.role === b.role) {
      dom++;
      if (a.style === b.style && a.rect.every((value, axis) => Math.abs(value - b.rect[axis]) <= 4)) layout++;
    }
  }
  const scores = { ssim: similarity(baseline.image, candidate.image), dom: count ? dom / count : 0, cssLayout: count ? layout / count : 0 };
  return { ...scores, passed: scores.ssim >= minimum.ssim && scores.dom >= minimum.dom && scores.cssLayout >= minimum.cssLayout };
}

/** Returns visible Dom. */
export function visibleDom() {
  return [...document.querySelectorAll("body *")].slice(0, 2000).flatMap(el => {
    const { x, y, width, height } = el.getBoundingClientRect(), s = globalThis.getComputedStyle(el);
    return width && height && s.visibility !== "hidden" ? [{ tag: el.tagName, parent: el.parentElement?.tagName,
      role: el.getAttribute("role"), rect: [x, y, width, height],
      style: [s.display, s.position, s.fontFamily, s.fontSize, s.color, s.backgroundColor].join(";") }] : [];
  });
}

/** Compare Workflow Evidence. */
export function compareWorkflowEvidence(directories, policy) {
  const read = (directory, id) => ({
    nodes: JSON.parse(readFileSync(path.join(directory, `visual-${id}.json`), "utf8")),
    image: PNG.sync.read(readFileSync(path.join(directory, `visual-${id}.png`))),
  });
  const checkpoints = policy.checkpoints.map(id => {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) throw new Error("Invalid visual checkpoint.");
    try {
      return { id, ...compareLookAndFeel(read(directories.legacy, id), read(directories.target, id), policy.minimum) };
    } catch {
      return { id, passed: false, reason: "Missing or invalid checkpoint evidence." };
    }
  });
  return { minimum: policy.minimum, checkpoints, passed: checkpoints.length > 0 && checkpoints.every(check => check.passed) };
}

/** Returns measure Look And Feel. */
export function measureLookAndFeel(browser, legacy, target, out) {
  const read = (side, address) => {
    const url = new URL(address);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid visual reference.");
    browser("close", "--all");
    browser("set", "viewport", "1280", "800");
    browser("open", url.href);
    const finalOrigin = browser("eval", "location.origin").replace(/^"|"$/g, "");
    if (finalOrigin !== url.origin) throw new Error("Visual reference redirected to another origin.");
    const nodes = JSON.parse(browser("eval", `(${visibleDom.toString()})()`));
    const file = path.join(out, `${side}-look-and-feel.png`);
    browser("screenshot", file);
    return { nodes, image: PNG.sync.read(readFileSync(file)) };
  };
  try {
    const verdict = compareLookAndFeel(read("legacy", legacy), read("candidate", target));
    writeFileSync(path.join(out, "look-and-feel.json"), JSON.stringify(verdict, null, 2));
    return verdict;
  } finally { browser("close", "--all"); }
}
