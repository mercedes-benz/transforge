// Implements legacy discovery clicks.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { crawlClickNetworkPolicy } from "./legacy-replay-network.mjs";

const pathFormat = /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,399}$/;
const sensitive = /(?:^|[/?_.&=-])(?:log|sign)[_-]?out(?:$|[/?_.&=-])|(?:[?&])(?:[^&=]*token|password|passwd|secret|credential|authorization|sessionid|jsessionid|api[_-]?key)=|;jsessionid=/i;
const anchor = /^#[A-Za-z][A-Za-z0-9_-]{0,79}$/;

function allowedPaths(paths, origin) {
  if (!Array.isArray(paths) || paths.length > 2000) throw new Error("Invalid click crawl allowlist.");
  return new Map(paths.map(path => {
    if (!pathFormat.test(path) || sensitive.test(decodeURIComponent(path))) throw new Error("Invalid click crawl path.");
    return [new URL(path, origin).href, path];
  }));
}

async function clickTargets(page, origin, approved, controls) {
  const result = [];
  for (const frame of page.frames()) {
    if (URL.parse(frame.url())?.origin !== origin) continue;
    const links = frame.locator("a[href]:not([target]), a[href][target='_self']");
    const addresses = await links.evaluateAll(nodes => nodes.map(node => node.href));
    for (const [index, address] of addresses.entries())
      if (approved.has(address)) result.push({ address, method: "GET", locator: links.nth(index) });
    for (const { path, selector, method, fields } of controls) {
      const address = new URL(path, origin).href;
      if (!approved.has(address)) continue;
      const locator = frame.locator(selector);
      if (await locator.count() === 1) result.push({ address, method, fields, locator });
    }
  }
  return result;
}

/** Discover Legacy Clicks. */
export async function discoverLegacyClicks(page, baseline, paths, marker, negatives = [], selectors, controls,
  network, closeSockets, pageLimit = 2000, initialMethod, progress = () => {}) {
  if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 2000 ||
      !Array.isArray(selectors) || selectors.length > 2000 || !selectors.every(selector => anchor.test(selector)))
    throw new Error("Invalid click crawl request.");
  const origin = new URL(baseline).origin;
  const approved = allowedPaths(paths, origin);
  const pages = [], attempted = new Set(), found = new Set(), visited = new Set();
  let blockedMutations = 0;
  const report = () => progress({ discovered: found.size, visited: visited.size,
    frontier: [...found].filter(address => !visited.has(address)).length, blockedMutations });
  const guard = (...args) => {
    const policy = crawlClickNetworkPolicy(origin, page, ...args);
    return { ...policy, block(address, method) {
      policy.block(address);
      if (method && !["GET", "HEAD", "OPTIONS"].includes(method)) { blockedMutations++; report(); }
    } };
  };
  const idle = guard();
  network.crawl = idle;
  await closeSockets();
  report();
  let method = initialMethod;
  const addressOf = () => page.url().split("#")[0];
  while (pages.length < pageLimit && attempted.size < 2000) {
    const current = addressOf();
    if (URL.parse(current)?.origin !== origin) return { authRequired: true };
    const frames = page.frames().filter(frame => URL.parse(frame.url())?.origin === origin);
    for (const frame of frames) {
      if (marker && await frame.evaluate(value => globalThis.document.body?.innerText.includes(value), marker))
        return { authRequired: true };
      for (const selector of negatives)
        if (await frame.locator(selector).isVisible().catch(() => false)) return { authRequired: true };
    }
    const targets = await clickTargets(page, origin, approved, controls);
    for (const target of targets) found.add(target.address);
    if (approved.has(current) && method && !pages.some(row => row.path === approved.get(current))) {
      found.add(current);
      visited.add(current);
      const anchors = await Promise.all(frames.map(frame => frame.evaluate(selectors =>
        selectors.filter(selector => globalThis.document.querySelector(selector)), selectors)));
      pages.push({ method, path: approved.get(current), anchors: [...new Set(anchors.flat())].sort(),
        links: [...new Set(targets.map(target => approved.get(target.address)))].sort() });
    }
    report();
    if (pages.length === pageLimit) break;
    const target = targets.find(target => !attempted.has(target.address) &&
      !pages.some(row => row.path === approved.get(target.address)));
    if (!target) break;
    attempted.add(target.address);
    const policy = guard(target.address, target.method, target.fields);
    network.crawl = policy;
    try {
      const response = page.waitForResponse(response => response.url() === target.address &&
        response.request().isNavigationRequest() && response.request().frame() === page.mainFrame() &&
        response.request().method() === target.method, { timeout: 3000 }).catch(() => undefined);
      await target.locator.click({ timeout: 3000 }).catch(() => {});
      const arrived = await response;
      if (policy.documentRedirect() || [401, 403].includes(arrived?.status())) return { authRequired: true };
      if (!arrived?.ok()) continue;
      await page.waitForURL(target.address, { timeout: 3000, waitUntil: "domcontentloaded" });
      method = target.method;
    } finally { network.crawl = idle; }
  }
  return { pages };
}
