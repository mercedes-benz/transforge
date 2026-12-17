// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { performance } from "node:perf_hooks";
import { URL } from "node:url";
import { z } from "zod";
import { replayNetworkPolicy } from "./legacy-replay-network.mjs";

const path = z.string().max(300).regex(/^\/(?!\/)[a-zA-Z0-9_./~-]*$/)
  .refine(value => !value.split("/").some(part => part === "." || part === ".."));
const input = z.strictObject({
  origin: z.url({ protocol: /^https?$/ }).max(256),
  entry: path,
  readOnlyPaths: z.array(path).min(1).max(401),
  pageLimit: z.number().int().min(1).max(30).default(10),
});
const redirects = new Set([301, 302, 303, 307, 308]);
const maxRequests = 400;
const staticAsset = /^\/[a-zA-Z0-9_./~-]+\.(?:css|m?js|png|gif|jpe?g|webp|svg|ico|woff2?|ttf|otf)$/i;

export function spiderPlan(value) {
  const plan = input.parse(value);
  const { origin } = new URL(plan.origin);
  if (plan.origin !== origin || !plan.readOnlyPaths.includes(plan.entry))
    throw new Error("The spider needs an exact origin and a reviewed entry route.");
  return { ...plan, origin };
}

function shape() {
  const counts = nodes => {
    const bag = Object.create(null);
    for (const name of nodes) bag[name] = (bag[name] ?? 0) + 1;
    return bag;
  };
  const elements = [...globalThis.document.querySelectorAll("body *")].slice(0, 5000);
  const roles = new Set(["alert", "article", "banner", "button", "checkbox", "dialog", "form", "heading",
    "link", "list", "listitem", "main", "navigation", "region", "search", "table", "textbox"]);
  const implicit = new Map([["a", "link"], ["button", "button"], ["main", "main"], ["nav", "navigation"],
    ["ul", "list"], ["ol", "list"], ["li", "listitem"], ["table", "table"]]);
  return {
    dom: counts(elements.map(node => node.localName).filter(name => /^[a-z][a-z0-9-]{0,63}$/.test(name))),
    accessibility: counts(elements.flatMap(node => {
      if (node.closest('[hidden],[aria-hidden="true"]')) return [];
      const role = node.getAttribute("role") ?? (/^h[1-6]$/.test(node.localName) ? "heading" : implicit.get(node.localName));
      return roles.has(role) ? [role] : [];
    })),
    links: elements.filter(node => node.localName === "a").map(node => node.href),
  };
}

/** Only reviewed, same-origin GETs and credential-free structural evidence leave the browser task. */
export async function spider(context, value) {
  const plan = spiderPlan(value);
  const approved = new Set(plan.readOnlyPaths.map(name => plan.origin + name));
  const policy = replayNetworkPolicy(plan.origin, { paths: plan.readOnlyPaths });
  const entries = [];
  let requests = 0;
  await context.routeWebSocket("**/*", socket => socket.close());
  await context.route("**/*", async route => {
    const request = route.request();
    const address = request.url();
    const type = request.resourceType();
    if (++requests > maxRequests || (!approved.has(address) && !staticAsset.test(address.slice(plan.origin.length))) ||
        !policy.allow({ address, method: request.method(), type })) return route.abort();
    const startedDateTime = new Date().toISOString();
    const start = performance.now();
    try {
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 5000 });
      try {
        const status = response.status();
        const time = Math.round(performance.now() - start);
        if (approved.has(address)) entries.push({ startedDateTime, time,
          request: { method: "GET", url: address, httpVersion: "", headers: [], queryString: [], cookies: [], headersSize: -1, bodySize: 0 },
          response: { status, statusText: "", httpVersion: "", headers: [], cookies: [],
            content: { size: -1, mimeType: "" }, redirectURL: "", headersSize: -1, bodySize: -1 },
          cache: {}, timings: { send: 0, wait: time, receive: 0 } });
        if (redirects.has(status)) await route.abort();
        else await route.fulfill({ response });
      } finally { await response.dispose(); }
    } catch { await route.abort().catch(() => {}); }
  });
  const queue = [plan.origin + plan.entry];
  const seen = new Set(queue);
  const pages = [];
  const page = await context.newPage();
  while (queue.length && pages.length < plan.pageLimit && requests <= maxRequests) {
    const address = queue.shift();
    const response = await page.goto(address, { waitUntil: "domcontentloaded", timeout: 8000 }).catch(() => undefined);
    const route = new URL(address).pathname;
    if (!response?.ok() || page.url() !== address) {
      pages.push({ route, status: response?.status() ?? 0 });
      continue;
    }
    const { links, ...evidence } = await page.evaluate(shape);
    pages.push({ route, status: response.status(), ...evidence });
    for (const link of [...new Set(links)].sort()) {
      if (!approved.has(link) || seen.has(link)) continue;
      seen.add(link);
      queue.push(link);
    }
  }
  const har = { log: { version: "1.2", creator: { name: "TransForge Spider", version: "1" }, entries } };
  return { pages, har, truncated: queue.length > 0 || requests > maxRequests };
}

export async function crawlWithChromium(plan, executablePath) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    return await spider(await browser.newContext({ serviceWorkers: "block", acceptDownloads: false }), plan);
  } finally { await browser.close(); }
}
