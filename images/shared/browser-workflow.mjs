// Implements browser workflow.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { visibleDom } from "./look-and-feel.mjs";

async function waitFor(check) {
  const deadline = Date.now() + 15_000;
  do {
    if (await check()) return;
    await delay(200);
  } while (Date.now() < deadline);
  throw new Error("Expected control did not become ready.");
}

/** Run Browser Workflow. */
export async function runBrowserWorkflow(context, workflow, out, env) {
  const allowed = new Set(workflow.origins.map(value => new URL(value).origin));
  if ([...allowed].some(value => !/^http:\/\/127\.0\.0\.1:\d+$/.test(value))) throw new Error("Workflow origins must be loopback relays.");
  const page = (await context.pages())[0] ?? await context.newPage();
  const checks = [];
  for (const { id, steps } of workflow.phases) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) throw new Error("Invalid browser workflow phase.");
    let stepNumber = 0;
    try {
      for (const step of steps) {
        stepNumber++;
        if (step.open) {
          const url = new URL(step.open);
          if (!allowed.has(url.origin) || url.username || url.password) throw new Error("Disallowed navigation.");
          await page.goto(url.href);
          continue;
        }
        if (!allowed.has(new URL(await page.url()).origin)) throw new Error("Disallowed workflow origin.");
        if (step.capture) {
          if (!/^[a-z][a-z0-9-]{0,39}$/.test(step.capture)) throw new Error("Invalid visual checkpoint.");
          if (workflow.visualCheckpoints?.includes(step.capture)) {
            const file = path.join(out, `visual-${step.capture}`);
            await page.screenshot({ path: `${file}.png` });
            writeFileSync(`${file}.json`, JSON.stringify(await page.evaluate(visibleDom)));
          }
          continue;
        }
        if (step.at) {
          await waitFor(async () => new URL(await page.url()).pathname === step.at);
          continue;
        }
        let item = step.selector?.startsWith("text=") ? page.getByText(step.selector.slice(5)) : page.locator(step.selector);
        if (step.text) {
          let index;
          await waitFor(async () => {
            index = await page.evaluate(({ selector, text }) => Array.from(document.querySelectorAll(selector))
              .findIndex(node => node.getClientRects().length && node.textContent.includes(text)), { selector: step.selector, text: step.text });
            return index >= 0;
          });
          item = item.nth(index);
          if (step.visible) continue;
          if (step.within) item = item.locator(step.within);
        }
        if (step.fromSecret) {
          if (!/^TF4_WORKFLOW_[A-Z_]+$/.test(step.fromSecret) || !env[step.fromSecret] ||
              !allowed.has(step.credentialOrigin)) throw new Error("Invalid workflow credential binding.");
          const bound = async () => new URL(await page.url()).origin === step.credentialOrigin;
          await waitFor(async () => await bound() && await item.isVisible());
          if (!await bound()) throw new Error("Invalid workflow credential binding.");
          await item.fill(env[step.fromSecret], { timeout: 10_000 });
        } else if (step.fill !== undefined) await item.fill(step.fill, { timeout: 10_000 });
        else if (step.select !== undefined) {
          if (!(await item.selectOption(step.select, { timeout: 10_000 })).length) throw new Error("Expected option was not selected.");
        } else if (step.press) {
          await item.click({ timeout: 10_000 });
          await page.keyPress(step.press);
        } else if (step.visible) {
          await waitFor(() => step.selector.startsWith("text=") ? item.isVisible() : page.evaluate(selector =>
            Array.from(document.querySelectorAll(selector)).some(node => node.getClientRects().length && globalThis.getComputedStyle(node).visibility === "visible"), step.selector));
        } else await item.click({ timeout: 10_000 });
      }
      if (workflow.screenshot && id !== "login") await page.screenshot({ path: path.join(out, `${id}.png`) });
      checks.push({ id, passed: true });
    } catch {
      if (workflow.inspectFailure) {
        if (workflow.screenshot && id !== "login")
          await page.screenshot({ path: path.join(out, `${id}-failed.png`) }).catch(() => undefined);
        const shape = await page.evaluate(() => ({
          path: globalThis.location.pathname,
          status: globalThis.performance.getEntriesByType("navigation")[0]?.responseStatus,
          scripts: Array.from(document.scripts, node => node.src ? new URL(node.src).pathname : null).filter(Boolean).slice(0, 5),
          resourceStatuses: globalThis.performance.getEntriesByType("resource").filter(entry => entry.initiatorType === "script" || entry.initiatorType === "fetch")
            .slice(0, 5).map(entry => ({ path: new URL(entry.name).pathname, status: entry.responseStatus })),
          httpsRequired: document.body.textContent.includes("HTTPS required"),
          controls: Array.from(document.querySelectorAll("input:not([type=hidden]), select, button")).slice(0, 30).map(node => ({
            tag: node.tagName, id: node.id, name: node.getAttribute("name"), type: node.getAttribute("type"),
            visible: Boolean(node.getClientRects().length), disabled: node.hasAttribute("disabled"),
          })),
        })).catch(() => null);
        checks.push({ id, passed: false, step: stepNumber, shape });
        break;
      }
      checks.push({ id, passed: false, step: stepNumber });
      break;
    }
  }
  return checks;
}
