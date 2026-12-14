// Implements interactive parity.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Stagehand, localBrowser } from "@browserbasehq/stagehand";
import { layoutSnapshot } from "./legacy-layout.mjs";
import { visibleDom } from "./look-and-feel.mjs";
import { waitForServer } from "./browser-run.mjs";
import { startTarget, targetUrl } from "./target-process.mjs";

/** Returns opened Browser. */
export async function openedBrowser(headless) {
  const browser = await localBrowser.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    headless, chromiumSandbox: false, args: ["--window-size=1280,800"] });
  try {
    const stage = await Stagehand.create({ browser, logging: { level: "off" } });
    const page = browser.context.pages()[0] ?? await browser.context.newPage();
    await page.setViewportSize(1280, 800);
    return { page, async close() { try { await stage.close(); } finally { await browser.close(); } } };
  } catch {
    await browser.close();
    throw new Error("Could not initialize the parity browser.");
  }
}

/** Capture Screen. */
export async function captureScreen(page, screen, allowed, authMarker) {
  const url = new URL(screen.address);
  if (!allowed(url)) throw new Error("Unapproved screen.");
  const response = await page.goto(url.href);
  if ([401, 403].includes(response?.status())) return { authRequired: true };
  const onOrigin = async () => new URL(await page.url()).origin === url.origin;
  const authenticated = async () => await onOrigin() &&
    (!authMarker || !await page.evaluate(marker => document.body?.innerText.includes(marker), authMarker));
  if (!await authenticated()) return { authRequired: true };
  for (const input of screen.inputs) {
    await page.locator(input.selector).fill(input.value, { timeout: 5000 });
    if (!await authenticated()) return { authRequired: true };
  }
  const deadline = Date.now() + 7000;
  while (!await page.locator(screen.read).isVisible()) {
    if (!await authenticated()) return { authRequired: true };
    if (Date.now() >= deadline) throw new Error("Screen output not visible.");
    await delay(100);
  }
  const inputValues = [];
  for (const { selector } of screen.inputs)
    inputValues.push(await page.evaluate(selector => document.querySelector(selector)?.value ?? null, selector));
  const text = await page.evaluate(selector => document.querySelector(selector)?.innerText ?? null, screen.read);
  if (!await authenticated() || text === null) return { authRequired: true };
  const receipt = createHash("sha256").update(JSON.stringify([inputValues, text.replace(/\s+/g, " ").trim()])).digest("hex");
  const nodes = await page.evaluate(visibleDom);
  const image = Buffer.from(await page.screenshot({})).toString("base64");
  const layout = screen.layout ? await page.evaluate(layoutSnapshot) : undefined;
  if (!await authenticated()) return { authRequired: true };
  return { receipt, nodes, image, ...(layout && { layout }) };
}

/** Capture Candidate. */
export async function captureCandidate(task) {
  const process = startTarget(task.validate);
  try {
    const origin = new URL(targetUrl(task.validate));
    await waitForServer(origin.href, process);
    const browser = await openedBrowser(true);
    try {
      const screen = { ...task.screen, address: new URL(task.screen.candidatePath, origin).href };
      return await captureScreen(browser.page, screen, url => url.origin === origin.origin);
    } finally { await browser.close(); }
  } finally { process.kill("SIGTERM"); }
}
