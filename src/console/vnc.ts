// Implements vnc.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { z } from "zod";
import { agentNamespace, kubectl, kubectlContext } from "../agents/crossplane.ts";
import { runId } from "./artifacts.ts";
import { canAct, type consoleAuth, type Identity } from "./auth.ts";
import { vncCloseCode } from "./vnc-close.ts";

const podName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const routes = /^\/api\/runs\/([^/]+)\/vnc\/ws$/;
const resources = z.object({ items: z.array(z.object({
  metadata: z.object({ name: podName, deletionTimestamp: z.string().optional(), labels: z.record(z.string(), z.string()).optional() }),
  status: z.object({ phase: z.string().optional(), initContainerStatuses: z.array(z.object({ name: z.string(), ready: z.boolean() })).optional() }).optional(),
})) });
const claims = z.object({ items: z.array(z.object({
  metadata: z.object({ name: podName, deletionTimestamp: z.string().optional() }),
  spec: z.object({ runtime: z.string(), runDir: z.string(), vncImage: z.string().optional() }),
})) });

const httpsOrigin = z.string().refine(value => {
  const url = URL.parse(value);
  return url?.protocol === "https:" && url.origin === value && !url.hostname.includes("*");
}, "Expected an exact HTTPS origin");

/** Returns vnc Allowed Origins. */
export function vncAllowedOrigins(value?: string): ReadonlySet<string> {
  return new Set(value?.trim() ? value.split(",").map(origin => httpsOrigin.parse(origin.trim())) : []);
}

/** Returns vnc Origin Allowed. */
export function vncOriginAllowed(origin: string, extra: ReadonlySet<string>, localAuth: boolean,
  address: ReturnType<Server["address"]>, publicOrigin?: string) {
  const local = new Set(address && typeof address === "object" ?
    [`http://127.0.0.1:${address.port}`, `http://localhost:${address.port}`] : []);
  if (publicOrigin === origin || (localAuth && (!publicOrigin || local.has(publicOrigin)) && local.has(origin))) return true;
  return Boolean(publicOrigin || localAuth) && extra.has(origin);
}

/** Returns vnc Display. */
export async function vncDisplay(id: string, control = kubectl): Promise<{ state: "ready"; pod: string } | { state: "recovering" } | undefined> {
  if (!runId.safeParse(id).success) return;
  const list = claims.parse(JSON.parse(await control(["-n", agentNamespace(), "get", "agentruns", "-o", "json", "--request-timeout=5s"])));
  const jobs = new Set(list.items.filter(({ metadata, spec }) => !metadata.deletionTimestamp &&
    ["controller-browser", "legacy-browser"].includes(spec.runtime) && spec.vncImage && spec.runDir.startsWith(`${id}/agent/`))
    .map(({ metadata }) => `${metadata.name}-job`));
  if (!jobs.size) return;
  const pods = resources.parse(JSON.parse(await control(["-n", agentNamespace(), "get", "pods", "-l", "tf4.transforge.io/vnc=true", "-o", "json", "--request-timeout=5s"])));
  const selected = pods.items.filter(({ metadata, status }) => !metadata.deletionTimestamp && status?.phase === "Running" &&
    jobs.has(metadata.labels?.["batch.kubernetes.io/job-name"] ?? ""));
  const sidecarReady = (pod: typeof selected[number], name: string) =>
    pod.status?.initContainerStatuses?.find(container => container.name === name)?.ready;
  const ready = selected.filter(pod => sidecarReady(pod, "x11vnc") && sidecarReady(pod, "websockify"));
  if (ready.length === 1) return { state: "ready", pod: ready[0]!.metadata.name };
  if (selected.length === 1 && sidecarReady(selected[0]!, "x11vnc") === false) return { state: "recovering" };
}

/** Returns vnc Pod. */
export async function vncPod(id: string, control = kubectl) {
  const display = await vncDisplay(id, control);
  if (display?.state === "ready") return display.pod;
}

type UpgradeLog = { method: string | null; path: string | null; originHost: string | null; status: number | null };

/** Returns vnc Upgrade. */
export function vncUpgrade(server: Server, authenticate: ReturnType<typeof consoleAuth>["authenticate"],
  allowedOrigin: (origin: string) => boolean, lookup = vncPod, forward = portForward,
  logClose = (code: number) => console.info("VNC WebSocket close code:", code),
  logUpgrade = (entry: UpgradeLog) => console.info("VNC WebSocket upgrade:", JSON.stringify(entry)),
  otherUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean,
  allowedRun: (user: Identity, id: string) => Promise<boolean> = async () => true) {
  const active = new Set<Duplex>();
  server.on("upgrade", (req, socket, head) => {
    if (otherUpgrade?.(req, socket, head)) return;
    const id = routes.exec(req.url ?? "")?.[1];
    const origin = req.headers.origin;
    const url = origin && URL.parse(origin);
    const pathname = req.url?.split("?", 1)[0];
    const pathId = routes.exec(pathname ?? "")?.[1];
    let recorded = false;
    const record = (status: number | null) => {
      if (recorded || !pathname?.startsWith("/api/runs/") || !pathname.endsWith("/vnc/ws")) return;
      recorded = true;
      logUpgrade({ method: req.method ?? null, path: pathId && runId.safeParse(pathId).success ? pathname : null,
        originHost: url && url.origin === origin && (url.protocol === "https:" || url.protocol === "http:") ? url.host : null,
        status });
    };
    const fail = (status: string) => {
      record(Number(status.slice(0, 3)));
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    socket.once("close", () => record(null));
    socket.on("error", () => socket.destroy());
    void (async () => {
      if (!id || !runId.safeParse(id).success) return fail("404 Not Found");
      if (!origin || !allowedOrigin(origin)) return fail("403 Forbidden");
      const user = await authenticate(req);
      if (!user) return fail("401 Unauthorized");
      if (!canAct(user, "launch")) return fail("403 Forbidden");
      if (!await allowedRun(user, id)) return fail("404 Not Found");
      const key = req.headers["sec-websocket-key"];
      const protocols = req.headers["sec-websocket-protocol"];
      if (req.method !== "GET" || req.headers.upgrade?.toLowerCase() !== "websocket" ||
        req.headers["sec-websocket-version"] !== "13" || typeof key !== "string" ||
        !/^[A-Za-z0-9+/]{22}==$/.test(key) || (protocols && protocols !== "binary"))
        return fail("400 Bad Request");
      if (active.size >= 8) return fail("503 Service Unavailable");
      active.add(socket);
      socket.once("close", () => active.delete(socket));
      const pod = await lookup(id);
      if (!pod) return fail("404 Not Found");
      if (socket.destroyed) return;
      const peer = await forward(pod, socket);
      if (socket.destroyed) return peer.destroy();
      proxyUpgrade(req, socket, peer, head, key, logClose, () => record(101));
    })().catch(() => { if (!socket.destroyed) fail("503 Service Unavailable"); });
  });
  return () => { for (const socket of active) socket.destroy(); };
}

function proxyUpgrade(req: IncomingMessage, socket: Duplex, peer: Duplex, head: Buffer, key: string,
  logClose: (code: number) => void, upgradedStatus: () => void) {
  let connected = false, logged = false;
  const closeCode = (code: number) => { if (!logged) { logged = true; logClose(code); } };
  const terminate = () => {
    if (connected) closeCode(1006);
    socket.destroy(); peer.destroy(); clearTimeout(timer); clearTimeout(handshake);
  };
  const timer = setTimeout(terminate, 15 * 60_000);
  const handshake = setTimeout(terminate, 5000);
  socket.once("close", terminate);
  peer.once("close", terminate);
  peer.on("error", terminate);
  let response: Buffer = Buffer.alloc(0);
  const accept = websocketAccept(key);
  const upgraded = (chunk: Buffer) => {
    response = Buffer.concat([response, chunk]);
    const split = response.indexOf("\r\n\r\n");
    if (split < 0) { if (response.length > 8192) terminate(); return; }
    clearTimeout(handshake);
    const header = response.subarray(0, split).toString("ascii");
    if (!header.startsWith("HTTP/1.1 101 ") || !header.split("\r\n").some(line =>
      /^sec-websocket-accept:/i.test(line) && line.slice(line.indexOf(":") + 1).trim() === accept)) return terminate();
    peer.off("data", upgraded);
    connected = true;
    upgradedStatus();
    const fromPeer = vncCloseCode(false, closeCode);
    const fromBrowser = vncCloseCode(true, closeCode);
    fromPeer(response.subarray(split + 4));
    fromBrowser(head);
    peer.on("data", fromPeer);
    socket.on("data", fromBrowser);
    socket.write(response);
    if (head.length) peer.write(head);
    peer.pipe(socket);
    socket.pipe(peer);
  };
  peer.on("data", upgraded);
  peer.write(`GET /websockify HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n${
    req.headers["sec-websocket-protocol"] ? "Sec-WebSocket-Protocol: binary\r\n" : ""}\r\n`);
}

export const websocketAccept = (key: string) =>
  createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");

function portForward(pod: string, client: Duplex): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const child = spawn("kubectl", [...kubectlContext(), "-n", agentNamespace(), "port-forward",
      "--address", "127.0.0.1", `pod/${podName.parse(pod)}`, ":6080"], { stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    const stop = () => { clearTimeout(timer); child.kill(); };
    const timer = setTimeout(() => { stop(); reject(new Error("Port-forward unavailable.")); }, 5000);
    child.once("error", reject);
    child.once("exit", () => { clearTimeout(timer); reject(new Error("Port-forward exited.")); });
    client.once("close", stop);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = /Forwarding from 127\.0\.0\.1:(\d+) -> 6080/.exec(output);
      if (!match) return;
      child.stdout.removeAllListeners("data");
      const peer = connect(Number(match[1]), "127.0.0.1");
      peer.on("error", error => { stop(); reject(error); });
      peer.once("connect", () => { clearTimeout(timer); resolve(peer); });
      peer.once("close", stop);
    });
  });
}
