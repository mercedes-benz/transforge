// Implements legacy discovery.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const logout = /(?:^|[/?_.&=-])(?:log|sign)[_-]?out(?:$|[/?_.&=-])/i;
const pathFormat = /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,399}$/;
const selectorFormat = /^#[A-Za-z][A-Za-z0-9_-]{0,79}$/;

function htmlHints(html, address, approved, selectors) {
  const links = new Set(), anchors = new Set();
  const body = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  for (const tag of body.matchAll(/<([\w:-]+)\b((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attributes = new Map([...tag[2].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
      .map(match => [match[1].toLowerCase(), match[2] ?? match[3]]));
    const selector = "#" + (attributes.get("id") ?? "");
    if (selectors.has(selector)) anchors.add(selector);
    if (tag[1].toLowerCase() !== "a") continue;
    const href = attributes.get("href")?.replaceAll("&amp;", "&");
    const destination = href && URL.parse(href, address);
    if (!destination || destination.username || destination.password || destination.hash) continue;
    if (approved.has(destination.href)) links.add(destination.href);
  }
  return { links: [...links].sort(), anchors: [...anchors].sort() };
}

/** Discover Legacy. */
export async function discoverLegacy(page, baseline, readOnlyPaths, marker, selectors, pageLimit = 2000, progress = () => {}) {
  if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 2000)
    throw new Error("Invalid discovery page limit.");
  if (!Array.isArray(selectors) || selectors.length > 2000 ||
      selectors.some(selector => typeof selector !== "string" || !selectorFormat.test(selector)))
    throw new Error("Invalid discovery anchors.");
  if (!Array.isArray(readOnlyPaths) || readOnlyPaths.length > 2000 ||
      readOnlyPaths.some(value => typeof value !== "string" || !pathFormat.test(value)))
    throw new Error("Invalid discovery allowlist.");
  const origin = new URL(baseline).origin;
  const approved = new Set(readOnlyPaths.filter(value => !logout.test(decodeSafe(value)))
    .map(value => new URL(value, origin).href));
  const queue = [...new Set([baseline, ...approved])].filter(address => approved.has(address));
  const seen = new Set(), pages = [];
  const report = () => progress({ discovered: seen.size + queue.length, visited: pages.length, frontier: queue.length, blockedMutations: 0 });
  report();
  while (queue.length && seen.size < pageLimit) {
    const address = queue.shift();
    if (seen.has(address)) continue;
    seen.add(address);
    report();
    const response = await page.evaluate(async ({ address, origin }) => {
      if (globalThis.location.origin !== origin) return { authRequired: true };
      const response = await fetch(address, { method: "GET", credentials: "same-origin", cache: "no-store",
        redirect: "manual", signal: globalThis.AbortSignal.timeout(2500) });
      if (response.type === "opaqueredirect" || [401, 403].includes(response.status)) return { authRequired: true };
      if (!response.ok || !response.headers.get("content-type")?.toLowerCase().includes("text/html") || !response.body) return {};
      const reader = response.body.getReader();
      const decoder = new globalThis.TextDecoder();
      let html = "", size = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) return { html: html + decoder.decode() };
          size += chunk.value.length;
          if (size > 1_000_000) return {};
          html += decoder.decode(chunk.value, { stream: true });
        }
      } finally { await reader.cancel().catch(() => {}); }
    }, { address, origin });
    if (response.authRequired || (marker && response.html?.includes(marker))) return { authRequired: true };
    if (!response.html) continue;
    const { links, anchors } = htmlHints(response.html, address, approved, new Set(selectors));
    const relative = value => value.slice(origin.length);
    pages.push({ method: "GET", path: relative(address), links: links.map(relative), anchors });
    for (const link of links) if (!seen.has(link) && !queue.includes(link)) queue.push(link);
    report();
  }
  return { pages };
}

function decodeSafe(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}
