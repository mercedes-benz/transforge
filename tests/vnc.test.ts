// Tests vnc.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Duplex } from "node:stream";
import test from "node:test";
import { agentRunManifest, kubectl } from "../src/agents/crossplane.ts";
import { vncAllowedOrigins, vncDisplay, vncOriginAllowed, vncPod, vncUpgrade } from "../src/console/vnc.ts";

test("VNC reconnect backs off, stops after five attempts, and can be cancelled or reset", async () => {
  const module = "../console/vnc.mjs";
  const { vncReconnect } = await import(module);
  const pending = new Map<number, () => void>();
  let attempts = 0;
  const retry = vncReconnect(() => attempts++, (fn: () => void, delay: number) => {
    pending.set(delay, fn); return delay;
  }, (delay: number) => pending.delete(delay));
  for (const delay of [1000, 2000, 4000, 8000, 16000]) {
    assert.equal(retry.schedule(), true);
    assert.equal(retry.schedule(), true);
    assert.deepEqual([...pending.keys()], [delay]);
    const fn = pending.get(delay)!;
    pending.delete(delay);
    fn();
  }
  assert.equal(attempts, 5);
  assert.equal(retry.schedule(), false);
  retry.reset();
  assert.equal(retry.schedule(), true);
  assert.deepEqual([...pending.keys()], [1000]);
  retry.cancel();
  assert.equal(pending.size, 0);
});

test("VNC raw channel supports wrapped WebSocket methods and event forwarding", async () => {
  const module = "../console/vnc.mjs";
  const { vncChannel } = await import(module);
  const socket = new class extends EventTarget {
    binaryType = "blob";
    protocol = "binary";
    readyState = 0;
    sent: Uint8Array[] = [];
    send(data: Uint8Array) { this.sent.push(data); }
    close() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
  }();
  const wrapper = new Proxy({}, {
    get(_target, key) {
      const value = Reflect.get(socket, key);
      return typeof value === "function" ? value.bind(socket) : value;
    },
    set(_target, key, value) { return Reflect.set(socket, key, value); },
  });
  assert.equal("send" in wrapper, false);
  const channel = vncChannel(wrapper);
  for (const prop of ["send", "close", "binaryType", "onerror", "onmessage", "onopen", "protocol", "readyState"])
    assert.ok(Object.keys(channel).includes(prop));
  channel.binaryType = "arraybuffer";
  assert.equal(socket.binaryType, "arraybuffer");
  assert.equal(channel.protocol, "binary");
  assert.equal(channel.readyState, "connecting");
  const payload = new Uint8Array([1, 2]);
  channel.send(payload);
  assert.deepEqual(socket.sent, [payload]);
  const events: Event[] = [];
  for (const name of ["open", "message", "error", "close"])
    channel[`on${name}`] = (event: Event) => events.push(event);
  socket.readyState = 1;
  assert.equal(channel.readyState, "open");
  const message = new MessageEvent("message", { data: payload.buffer });
  socket.dispatchEvent(new Event("open"));
  socket.dispatchEvent(message);
  socket.dispatchEvent(new Event("error"));
  channel.close();
  assert.equal(channel.readyState, "closed");
  assert.deepEqual(events.map(event => event.type), ["open", "message", "error", "close"]);
  assert.equal(events[1], message);
});

test("VNC extra origins must be exact HTTPS origins", () => {
  assert.deepEqual([...vncAllowedOrigins()], []);
  assert.deepEqual([...vncAllowedOrigins("https://preview.test, https://console.test:8443")],
    ["https://preview.test", "https://console.test:8443"]);
  for (const origin of ["*", "null", "http://preview.test", "https://*.preview.test", "https://preview.test/",
    "https://preview.test?a=1", "https://preview.test#hash", "https://user@preview.test", "https://preview.test,"]) {
    assert.throws(() => vncAllowedOrigins(origin));
  }
});

test("VNC binds the selected run to a single running, ready controller pod", async () => {
  const claim = { metadata: { name: "controller" }, spec: { runDir: "fixture/agent/001-login", runtime: "controller-browser", vncImage: "image" } };
  const pod = { metadata: { name: "controller-pod", labels: { "batch.kubernetes.io/job-name": "controller-job" } },
    status: { phase: "Running", initContainerStatuses: [{ name: "websockify", ready: true }, { name: "x11vnc", ready: true }] } };
  const control = async (args: string[]) => JSON.stringify({ items: args.includes("agentruns") ? [claim] : [pod] });
  assert.equal(await vncPod("other-run", control), undefined);
  assert.equal(await vncPod("fixture", control), "controller-pod");
  pod.status.initContainerStatuses[0]!.ready = false;
  assert.equal(await vncPod("fixture", control), undefined);
  assert.equal(await vncDisplay("fixture", control), undefined);
  pod.status.initContainerStatuses[0]!.ready = true;
  pod.status.initContainerStatuses[1]!.ready = false;
  assert.deepEqual(await vncDisplay("fixture", control), { state: "recovering" });
  assert.equal(await vncPod("fixture", control), undefined);
  assert.equal(await vncDisplay("other-run", control), undefined);
  pod.status.initContainerStatuses[1]!.ready = true;
  assert.deepEqual(await vncDisplay("fixture", control), { state: "ready", pod: "controller-pod" });
});

test("local VNC accepts both exact loopback origins without broadening a public Console", () => {
  const address = { address: "127.0.0.1", family: "IPv4", port: 18306 };
  const local = "http://127.0.0.1:18306", alias = "http://localhost:18306";
  const extra = vncAllowedOrigins("https://preview.test");
  for (const publicOrigin of [undefined, local, alias]) {
    assert.equal(vncOriginAllowed(local, extra, true, address, publicOrigin), true);
    assert.equal(vncOriginAllowed(alias, extra, true, address, publicOrigin), true);
    assert.equal(vncOriginAllowed("https://preview.test", extra, true, address, publicOrigin), true);
    for (const wrong of ["http://localhost:18307", "http://localhost.evil.test:18306", "http://127.0.0.2:18306"])
      assert.equal(vncOriginAllowed(wrong, extra, true, address, publicOrigin), false);
  }
  assert.equal(vncOriginAllowed(alias, extra, false, address, local), false);
  assert.equal(vncOriginAllowed(alias, extra, true, address, "https://console.test"), false);
});

test("VNC WebSocket authorization precedes cluster lookup and rejects cross-origin access", async context => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const preview = "https://preview.test";
  const extra = vncAllowedOrigins(preview);
  const roles = ["viewer", "operator", "approver"] as const;
  const upgrades: unknown[] = [];
  let lookups = 0;
  const stop = vncUpgrade(server, async req => {
    const role = roles.find(value => req.headers["x-fixture-role"] === value);
    if (role) return { role, subject: "fixture", mode: "local", name: "Fixture" };
  }, from => from === origin || extra.has(from), async () => { lookups++; return undefined; },
  undefined, undefined, entry => upgrades.push(entry));
  context.after(() => { stop(); server.close(); });
  const upgrade = (role = "", from = origin) => new Promise<number | undefined>((resolve, reject) => {
    const req = request(`${origin}/api/runs/fixture/vnc/ws`, { headers: {
      "X-Fixture-Role": role, Cookie: "fixture=not-for-logging", Origin: from, Upgrade: "websocket", Connection: "Upgrade",
      "Sec-WebSocket-Key": randomBytes(16).toString("base64"), "Sec-WebSocket-Version": "13",
    } }, res => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject).end();
  });
  assert.equal(await upgrade(), 401);
  assert.equal(await upgrade("viewer"), 403);
  assert.equal(await upgrade("operator", "https://example.test"), 403);
  assert.equal(await upgrade("operator", `${preview}.example.test`), 403);
  assert.equal(await upgrade("", preview), 401);
  assert.equal(await upgrade("viewer", preview), 403);
  assert.equal(lookups, 0);
  assert.equal(await upgrade("operator"), 404);
  assert.equal(await upgrade("approver"), 404);
  assert.equal(await upgrade("operator", preview), 404);
  assert.equal(lookups, 3);
  assert.deepEqual(upgrades, [
    [new URL(origin).host, 401], [new URL(origin).host, 403], ["example.test", 403],
    ["preview.test.example.test", 403], ["preview.test", 401], ["preview.test", 403],
    [new URL(origin).host, 404], [new URL(origin).host, 404], ["preview.test", 404],
  ].map(([originHost, status]) => ({ method: "GET", path: "/api/runs/fixture/vnc/ws", originHost, status })));
});

test("VNC proxy logs only the first close code and identifies an abnormal disconnect", { timeout: 5000 }, async context => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const codes: unknown[][] = [];
  const statuses: (number | null)[] = [];
  const logged = new EventTarget();
  const stop = vncUpgrade(server, async () => ({ role: "operator", subject: "fixture", mode: "local", name: "Fixture" }),
    from => from === origin, async () => "fixture", async () => new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        const key = /Sec-WebSocket-Key: ([^\r]+)\r/.exec(chunk.toString())?.[1];
        if (key) {
          const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
          this.push(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        }
        done();
      },
    }), (...args) => { codes.push(args); logged.dispatchEvent(new Event("code")); }, entry => statuses.push(entry.status));
  context.after(() => { stop(); server.close(); });
  for (const normal of [true, false]) {
    const req = request(`${origin}/api/runs/fixture/vnc/ws`, { headers: {
      Origin: origin, Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
    } });
    req.end();
    const [response, socket] = await once(req, "upgrade");
    assert.equal(response.statusCode, 101);
    context.after(() => socket.destroy());
    const closed = once(socket, "close");
    if (normal) {
      const mask = Buffer.from([1, 2, 3, 4]);
      const payload = Buffer.concat([Buffer.from([3, 232]), Buffer.from("never log this reason")]);
      const frame = Buffer.concat([Buffer.from([0x88, 0x80 + payload.length]), mask,
        Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]!))]);
      socket.write(Buffer.concat([Buffer.from([0x82, 0x80, 1, 2, 3, 4]), frame.subarray(0, 7)]));
      const code = once(logged, "code");
      socket.write(frame.subarray(7));
      await code;
    }
    stop();
    await closed;
  }
  assert.deepEqual(codes, [[1000], [1006]]);
  assert.deepEqual(statuses, [101, 101]);
});

test("fixture AgentRun forwards the real VNC greeting through the console WebSocket", {
  skip: process.env.TF4_KIND !== "1" && process.env.TF4_VNC_FIXTURE !== "1", timeout: 90_000,
}, async context => {
  const id = `vnc-fixture-${Date.now()}`;
  const name = `tf4-${id}`;
  const relative = `${id}/agent/001-display`;
  const dir = path.resolve("runs", relative);
  await Promise.all(["input/build", "workspace", "output"].map(part => mkdir(path.join(dir, part), { recursive: true })));
  await writeFile(path.join(dir, "input/build/serve.mjs"), 'import { createServer } from "node:http"; createServer((_req,res)=>{res.statusCode=503;res.end("Waiting");}).listen(4391,"127.0.0.1");');
  await writeFile(path.join(dir, "input/task.json"), JSON.stringify({ validate: {
    build: { cmd: "node", args: ["-e", "0"] }, serve: { cmd: "node", args: ["serve.mjs"], port: 4391 },
    entry: "/waiting", scenarios: [],
  }, control: { mode: "stagehand" } }));
  const control = (args: string[], input?: string) => kubectl(["-n", "tf4", ...args], input);
  await control(["create", "secret", "generic", name]);
  context.after(async () => {
    await control(["delete", "agentrun", name, "--ignore-not-found", "--wait=false"]);
    await control(["delete", "secret", name, "--ignore-not-found"]);
  });
  await control(["create", "-f", "-"], JSON.stringify(agentRunManifest({
    name, namespace: "tf4", runtime: "controller-browser", image: "tf4/agent-controller-browser:0.1.0",
    runDir: relative, timeoutSeconds: 75, rawTokenBudget: 1, secretName: name, controllerMode: "stagehand", vnc: true, env: {},
  })));
  for (let attempt = 0; attempt < 45 && !await vncPod(id); attempt++) await new Promise(resolve => setTimeout(resolve, 1000));
  assert.ok(await vncPod(id), "the controller's three display sidecars became ready");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const stop = vncUpgrade(server, async () => ({ role: "operator", subject: "fixture", mode: "local", name: "Fixture" }), from => from === origin);
  context.after(() => { stop(); server.close(); });
  const greeting = await new Promise<string>((resolve, reject) => {
    const req = request(`${origin}/api/runs/${id}/vnc/ws`, { headers: {
      Origin: origin, Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Protocol": "binary",
      "Sec-WebSocket-Key": randomBytes(16).toString("base64"), "Sec-WebSocket-Version": "13",
    } }, response => { response.resume(); reject(new Error(`Upgrade status: ${response.statusCode}`)); });
    req.on("upgrade", (_res, socket, head) => {
      const read = (chunk: Buffer) => { socket.destroy(); resolve(chunk.subarray(2).toString("ascii")); };
      socket.setTimeout(5000, () => { socket.destroy(); reject(new Error("No VNC greeting.")); });
      if (head.length) read(head);
      else { socket.once("data", read); socket.resume(); }
    });
    req.on("error", reject).end();
  });
  assert.match(greeting, /^RFB 003\.00[38]/);
});
