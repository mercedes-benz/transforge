// Tests vnc recovery panel.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";

test("VNC recovering panel announces recovery without opening a socket", async context => {
  class Element {
    children: Element[] = [];
    textContent = "";
    dataset = {};
    isConnected = true;
    setAttribute() {}
    addEventListener() {}
    append(...children: Element[]) { this.children.push(...children); }
  }
  const mounts = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    document: { createElement: () => new Element(), querySelector: () => new Element() },
    MutationObserver: class { observe() {} },
    WebSocket: class { constructor() { assert.fail("opened a socket while recovering"); } },
  })) {
    mounts.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  context.after(() => {
    for (const [key, original] of mounts) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const module = "../console/vnc.mjs";
  const { vncPanel } = await import(module);
  const panel = vncPanel({ vncRecovering: true, vncAvailable: false, runStatus: "waiting_auth" },
    { canLaunch: true }, () => {}, true) as Element;
  assert.equal(panel.children[0]?.children[0]?.children[0]?.textContent, "Recovering display");
});

test("the sign-in verdict renders HTTP 200 timeout evidence without marking the session signed in", async () => {
  const module = "../console/vnc.mjs";
  const { updateSignInVerdict } = await import(module);
  const node = { textContent: "" };
  updateSignInVerdict(node, { probe: { path: "/start", status: 200, at: "2026-12-07T00:00:00.000Z",
    readySelector: ".menu", readyMatched: true, timeoutMarker: "EXPIRED", timeoutMatched: false, reason: "probe-timeout" } }, false);
  assert.match(node.textContent, /^Not signed in.*session-timeout page/);
  assert.match(node.textContent, /\/start · HTTP 200 · 2026-12-07T00:00:00.000Z/);
  assert.match(node.textContent, /\.menu matched; EXPIRED not matched/);
});
