// Implements legacy replay network.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { URLSearchParams } from "node:url";

const staticTypes = new Set(["stylesheet", "script", "image", "font", "media"]);
const activeTypes = new Set(["document", "xhr", "fetch"]);
const logout = /(?:^|[/?_.&=-])(?:log|sign)[_-]?out(?:$|[/?_.&=-])/i;
const action = /\.do(?:[;/]|$)/i;
const staticFile = /\.(?:css|m?js|png|gif|jpe?g|webp|svg|ico|woff2?|ttf|otf|mp4|webm)$/i;
const digest = value => createHash("sha256").update(value).digest("hex");

/** Returns replay Network Policy. */
export function replayNetworkPolicy(origin, { paths, mutation }) {
  const reviewed = new Set(paths.map(path => {
    const url = new URL(path, origin);
    if (url.origin !== origin || url.username || url.password || url.hash || !path.startsWith("/") || path.startsWith("//"))
      throw new Error("Invalid reviewed replay URL.");
    return url.href;
  }));
  let mutationDispatched = false;
  let documentRedirect = false;
  const blocked = new Set();
  const allow = ({ address, method, type, body, contentType }) => {
    let url, decoded;
    try {
      url = new URL(address);
      decoded = decodeURIComponent(url.pathname + url.search);
    } catch { return false; }
    if (url.origin !== origin || url.username || url.password || logout.test(decoded)) return false;
    if (method === "GET" && activeTypes.has(type)) return reviewed.has(url.href);
    if (method === "GET" && staticTypes.has(type)) return !action.test(decodeURIComponent(url.pathname));
    if (!mutationDispatched && mutation && activeTypes.has(type) && url.href === mutation.address &&
        method === mutation.method && contentType === mutation.contentType && digest(body ?? "") === mutation.bodySha256) {
      mutationDispatched = true;
      return true;
    }
    return false;
  };
  const block = address => {
    const path = URL.parse(address)?.pathname;
    if (path && blocked.size < 200) blocked.add(path.slice(0, 400));
  };
  return { allow, block, blocked: () => [...blocked].sort(), mutationDispatched: () => mutationDispatched,
    markDocumentRedirect: () => { documentRedirect = true; }, documentRedirect: () => documentRedirect };
}

function approvedForm(body, type, fields) {
  if (!fields || !/^application\/x-www-form-urlencoded(?:;|$)/i.test(type ?? "") || !body || body.length > 16_384)
    return false;
  const submitted = new URLSearchParams(body.toString("utf8"));
  if (submitted.size !== Object.keys(fields).length) return false;
  return Object.entries(fields).every(([name, value]) => {
    const actual = submitted.getAll(name);
    return actual.length === 1 && (value === null ? Boolean(actual[0]) : actual[0] === value);
  });
}

/** Returns crawl Click Network Policy. */
export function crawlClickNetworkPolicy(origin, page, address, method, fields) {
  const assets = replayNetworkPolicy(origin, { paths: [] });
  let dispatched = false;
  return { ...assets, allow(request) {
    if (request.type === "document" && !dispatched && request.address === address &&
        request.frame === page.mainFrame() && request.method === method && !logout.test(decodeURIComponent(address)) &&
        (method === "GET" || method === "POST" && approvedForm(request.body, request.contentType, fields))) {
      dispatched = true;
      return true;
    }
    return staticFile.test(URL.parse(request.address)?.pathname ?? "") && assets.allow(request);
  } };
}

/** Returns route Replay. */
export async function routeReplay(context, state) {
  await context.route("**/*", async route => {
    const policy = state.current ?? state.crawl;
    if (!policy) { await route.continue(); return; }
    const request = route.request();
    const address = request.url();
    const abort = async () => {
      policy.block(address, request.method());
      await route.abort();
    };
    let frame;
    try { frame = request.frame(); } catch { /* a new target has no frame yet */ }
    if (!policy.allow({ address, method: request.method(), type: request.resourceType(), frame, body: request.postDataBuffer(),
      contentType: request.headers()["content-type"] })) { await abort(); return; }
    try {
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
      if (response.status() >= 300 && response.status() < 400 && response.headers().location) {
        if (request.resourceType() === "document") policy.markDocumentRedirect();
        policy.block(new URL(response.headers().location, address).href);
        await abort();
        return;
      }
      await route.fulfill({ response });
    } catch { await abort().catch(() => {}); }
  });
  const sockets = new Set();
  await context.routeWebSocket("**/*", socket => {
    if (state.current ?? state.crawl) {
      (state.current ?? state.crawl).block(socket.url());
      void socket.close();
      return;
    }
    sockets.add(socket);
    socket.onClose(() => { sockets.delete(socket); });
    socket.connectToServer();
  });
  return async () => {
    await Promise.all([...sockets].map(async socket => {
      (state.current ?? state.crawl)?.block(socket.url());
      await socket.close().catch(() => {});
    }));
  };
}
