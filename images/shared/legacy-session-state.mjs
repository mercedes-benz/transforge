// Implements legacy session state.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const probeRetryDelays = [1000, 2000, 4000];

/** Returns whether the browser's own initial navigation must be ignored; a public entry with no form is observed. */
export function initialOpening(task) {
  if (task.publicEntry !== undefined && typeof task.publicEntry !== "boolean") throw new Error("Invalid public entry flag.");
  return !(task.publicEntry === true && !task.form);
}

/** Returns observe Legacy Session. */
export function observeLegacySession(page, { url, marker, readySelector, keepaliveMinutes, recordProbe = () => {},
  report = () => {}, negativeSelectors = [], protectedRoutes = [url.pathname + url.search], entryPath, getProbe = true,
  operatorPage = () => true }, now = Date.now) {
  const protectedAddresses = new Set(protectedRoutes.map(route => new URL(route, url).href));
  const entryAddress = entryPath && new URL(entryPath, url).href;
  let document = 0;
  let pendingNavigation, navigation;
  let nextPing = 0;
  let failedProbes = 0;
  let lastProbe;
  let hadMarker = false;
  const resetProbe = () => { nextPing = 0; failedProbes = 0; };
  const frameChanged = () => { document++; };
  const mainNavigation = request => {
    try { return request.isNavigationRequest() && request.frame() === page.mainFrame(); }
    catch { return false; }
  };
  page.on("request", request => {
    if (!mainNavigation(request)) return;
    frameChanged();
    pendingNavigation = undefined;
    navigation = undefined;
  });
  page.on("response", response => {
    if (!operatorPage() || !mainNavigation(response.request())) return;
    pendingNavigation = { address: response.url(), method: response.request().method(),
      status: response.status(), at: new Date(now()).toISOString() };
  });
  page.on("frameattached", frameChanged);
  page.on("framedetached", frameChanged);
  page.on("framenavigated", frame => {
    frameChanged();
    if (frame !== page.mainFrame()) return;
    if (pendingNavigation?.address === frame.url().split("#")[0]) {
      navigation = pendingNavigation;
      pendingNavigation = undefined;
    }
    resetProbe();
    lastProbe = undefined;
  });

  const observe = async (state, { force = false } = {}) => {
    const current = page.url();
    if (current === "about:blank") return "connecting";
    const observed = document;
    const signals = await Promise.all(page.frames().map(async frame => {
      const address = frame.url();
      if (address !== "about:blank" && address !== "about:srcdoc" && URL.parse(address)?.origin !== url.origin) return;
      const expired = await frame.evaluate(({ origin, marker }) => globalThis.origin === origin ?
        (globalThis.document.body?.innerText.includes(marker) ?? false) : undefined,
      { origin: url.origin, marker }).catch(() => undefined);
      if (expired === undefined) return;
      const visible = selector => frame.locator(selector).isVisible().catch(() => false);
      const negatives = await Promise.all(negativeSelectors.map(async selector => await visible(selector) ? selector : undefined));
      return { expired, ready: await visible(readySelector), negatives };
    }));
    if (observed !== document) return state ?? "connecting";
    const readyMatched = signals.some(signal => signal?.ready);
    const timeoutMatched = signals.some(signal => signal?.expired);
    const negativeMatched = negativeSelectors.filter(selector => signals.some(signal => signal?.negatives.includes(selector)));
    const sameOrigin = URL.parse(current)?.origin === url.origin;
    const currentAddress = current.split("#")[0];
    const response = navigation?.address === currentAddress ? navigation : undefined;
    const navigationReason = !sameOrigin ? "other-origin" : timeoutMatched ? "page-timeout" :
      negativeMatched.length ? "negative-marker" : !readyMatched ? "marker-missing" :
        !protectedAddresses.has(currentAddress) ? "protected-route-mismatch" :
          !response ? "navigation-unobserved" : response.status < 200 || response.status >= 300 ? "navigation-http" : "passed";
    const eligible = navigationReason === "passed";
    if (eligible !== hadMarker) {
      resetProbe();
      if (eligible) lastProbe = undefined;
    }
    hadMarker = eligible;
    if (getProbe && (force || (!lastProbe && sameOrigin) || (eligible && now() >= nextPing))) {
      const { status, reason } = await protectedProbe(page, url, marker);
      const checkedAt = now();
      recordProbe({ status, at: new Date(checkedAt).toISOString() });
      if (observed !== document) return "waiting_auth";
      lastProbe = { status, at: new Date(checkedAt).toISOString(), reason };
      if (reason === "passed") {
        failedProbes = 0;
        nextPing = checkedAt + keepaliveMinutes * 60_000;
      } else {
        nextPing = checkedAt + (probeRetryDelays[failedProbes++] ?? Infinity);
      }
    }
    report({ path: protectedAddresses.has(currentAddress) || currentAddress === entryAddress ? new URL(currentAddress).pathname.split(";")[0] : null,
      readySelector, timeoutMarker: marker,
      readyMatched, timeoutMatched, negativeMatched, status: response?.status ?? null, at: response?.at ?? null,
      kind: "navigation", reason: eligible && getProbe ? lastProbe?.reason ?? "not-probed" : navigationReason,
      ...(lastProbe ? { getProbe: { path: url.pathname.split(";")[0], status: lastProbe.status, at: lastProbe.at } } : {}) });
    return eligible && (!getProbe || lastProbe?.reason === "passed") ? "ready" : "waiting_auth";
  };
  return Object.assign(observe, { currentDocument: () => navigation?.address === page.url().split("#")[0] ?
    { ...navigation, document } : undefined,
  currentMethod: () => navigation?.address === page.url().split("#")[0] &&
    ["GET", "POST"].includes(navigation?.method) ? navigation.method : undefined });
}

async function protectedProbe(page, url, marker) {
  let response, status = null;
  try {
    response = await page.context().request.get(url.href, {
      headers: { "cache-control": "no-cache" }, timeout: 10_000,
    });
    status = response.status();
    const reason = URL.parse(response.url())?.origin !== url.origin ? "probe-redirect" :
      status < 200 || status >= 300 ? "probe-http" :
        marker && (await response.text()).includes(marker) ? "probe-timeout" : "passed";
    return { status, reason };
  } catch { return { status, reason: "probe-error" }; }
  finally { await response?.dispose().catch(() => {}); }
}
