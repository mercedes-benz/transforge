// Proxies authenticated editor HTTP and WebSocket traffic without forwarding Console credentials.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { runId } from "./artifacts.ts";
import { websocketAccept } from "./vnc.ts";

const route = /^\/api\/runs\/([^/]+)\/workspace-editor\/([^/]+)\/(token|ws)?$/;
const requestId = z.uuid();
const websocketKey = /^[A-Za-z0-9+/]{22}==$/;
type Target = { ip: string; active: (touch: boolean) => Promise<boolean> };
type Authorize = (req: IncomingMessage, runId: string, requestId: string) => Promise<Target | undefined>;

export function editorProxy(origin: string, authorize: Authorize, port = 7681) {
  const sockets = new Set<Duplex>();
  function parse(req: IncomingMessage) {
    const match = route.exec(req.url ?? "");
    if (!match || !runId.safeParse(match[1]).success || !requestId.safeParse(match[2]).success) return;
    return { id: match[1]!, request: match[2]!, endpoint: match[3] ?? "" };
  }
  async function target(req: IncomingMessage, path: NonNullable<ReturnType<typeof parse>>) {
    const dest = await authorize(req, path.id, path.request);
    return dest && isIP(dest.ip) && await dest.active(true) ? dest : undefined;
  }
  return {
    matches: (req: IncomingMessage) => !!parse(req),
    async http(req: IncomingMessage, res: ServerResponse) {
      const path = parse(req);
      if (!path || path.endpoint === "ws") return false;
      if (req.method !== "GET") { res.writeHead(405).end(); return true; }
      const sameOrigin = req.headers.origin === origin || (req.headers.origin === undefined &&
        req.headers["sec-fetch-site"] === "same-origin" && URL.parse(req.headers.referer ?? "")?.origin === origin);
      const dest = sameOrigin && await target(req, path);
      if (!dest) { res.writeHead(403).end(); return true; }
      await new Promise<void>((resolve, reject) => {
        const upstream = request({ hostname: dest.ip, port, path: `/${path.endpoint}`, agent: false, timeout: 5000 }, response => {
          if (response.statusCode !== 200) { response.resume(); res.writeHead(502).end(); resolve(); return; }
          res.writeHead(200, {
            "Content-Type": path.endpoint === "token" ? "application/json" : "text/html; charset=utf-8",
            "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
            "Referrer-Policy": "same-origin",
          });
          void pipeline(response, res).then(resolve, reject);
        });
        upstream.once("error", reject);
        upstream.once("timeout", () => upstream.destroy(new Error("Editor request timed out.")));
        res.once("close", () => upstream.destroy());
        upstream.end();
      });
      return true;
    },
    upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
      const fail = (status: string) => { if (!socket.destroyed) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
      socket.on("error", () => socket.destroy());
      void (async () => {
        const path = parse(req), key = req.headers["sec-websocket-key"];
        if (!path || path.endpoint !== "ws") return fail("404 Not Found");
        if (req.headers.origin !== origin) return fail("403 Forbidden");
        if (req.method !== "GET" || req.headers.upgrade?.toLowerCase() !== "websocket" ||
            req.headers["sec-websocket-version"] !== "13" || !key || !websocketKey.test(key) ||
            req.headers["sec-websocket-protocol"] !== "tty") return fail("400 Bad Request");
        if (sockets.size >= 8) return fail("503 Service Unavailable");
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        const dest = await target(req, path);
        if (!dest) return fail("403 Forbidden");
        if (socket.destroyed) return;
        const authority = new URL(origin).host;
        const upstream = request({ hostname: dest.ip, port, path: "/ws", agent: false, timeout: 5000, headers: {
          Host: authority, Origin: origin, Connection: "Upgrade", Upgrade: "websocket",
          "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13", "Sec-WebSocket-Protocol": "tty",
        } });
        upstream.once("error", () => fail("502 Bad Gateway"));
        upstream.once("timeout", () => upstream.destroy(new Error("Editor upgrade timed out.")));
        socket.once("close", () => upstream.destroy());
        upstream.once("response", response => { response.resume(); fail("502 Bad Gateway"); });
        upstream.once("upgrade", (response, peer, first) => {
          const accept = response.headers["sec-websocket-accept"];
          if (response.statusCode !== 101 || response.headers["sec-websocket-protocol"] !== "tty" ||
              accept !== websocketAccept(key) || socket.destroyed) {
            peer.destroy(); return fail("502 Bad Gateway");
          }
          let activity = head.length > 0, checking = false;
          const close = () => { clearInterval(check); clearTimeout(cap); socket.destroy(); peer.destroy(); };
          const check = setInterval(() => {
            if (checking) return;
            checking = true;
            const touch = activity;
            activity = false;
            void dest.active(touch).then(ok => { if (!ok) close(); }, close).finally(() => { checking = false; });
          }, 5000).unref();
          const cap = setTimeout(close, 3_600_000).unref();
          socket.once("close", close);
          peer.once("close", close);
          peer.once("error", close);
          socket.on("data", () => { activity = true; });
          socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: tty\r\n\r\n`);
          if (first.length) socket.write(first);
          if (head.length) peer.write(head);
          socket.pipe(peer).pipe(socket);
        });
        upstream.end();
      })().catch(() => fail("503 Service Unavailable"));
    },
    close() { for (const socket of sockets) socket.destroy(); },
  };
}
