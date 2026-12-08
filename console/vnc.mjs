// Implements vnc.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

/** Returns vnc Channel. */
export function vncChannel(socket) {
  const channel = {
    send(data) { socket.send(data); },
    close() { socket.close(); },
    get binaryType() { return socket.binaryType; },
    set binaryType(value) { socket.binaryType = value; },
    get protocol() { return socket.protocol; },
    get readyState() { return ["connecting", "open", "closing", "closed"][socket.readyState] ?? socket.readyState; },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  };
  for (const name of ["open", "message", "error", "close"])
    socket.addEventListener(name, event => channel[`on${name}`]?.(event));
  return channel;
}

/** Returns vnc Reconnect. */
export function vncReconnect(connect, setTimer = globalThis.setTimeout, clearTimer = globalThis.clearTimeout) {
  let attempts = 0;
  let timer;
  const cancel = () => { clearTimer(timer); timer = undefined; };
  return {
    cancel,
    reset() { cancel(); attempts = 0; },
    schedule() {
      if (timer !== undefined) return true;
      if (attempts >= 5) return false;
      timer = setTimer(() => { timer = undefined; connect(); }, 1000 * 2 ** attempts++);
      return true;
    },
  };
}

const probeReasons = {
  "not-probed": "The protected probe hasn't run yet.",
  "page-timeout": "The open page shows the session-timeout marker.",
  "other-origin": "The browser is not on the legacy application's origin.",
  "marker-missing": "The signed-in marker is not visible.",
  "probe-redirect": "The protected probe redirected outside the legacy application.",
  "probe-http": "The protected probe did not return a successful HTTP status.",
  "probe-timeout": "The protected probe returned the session-timeout page.",
  "probe-error": "The protected probe could not be completed.",
  "protected-route-mismatch": "The open page is not a configured protected route.",
  "navigation-unobserved": "No document response was observed for this page.",
  "navigation-http": "The document did not return a successful HTTP status.",
  "negative-marker": "A signed-out marker is visible.",
  passed: "The protected page passed the sign-in checks.",
};

/** Returns sign In Verified. */
export function signInVerified(summary) {
  return summary.availableActions?.includes("resume") || summary.runStatus === "resuming_legacy";
}

/** Update Sign In Verdict. */
export function updateSignInVerdict(node, evidence, ready) {
  const probe = evidence?.probe;
  if (!node || !probe) return;
  const result = [
    ready ? "Signed in" : "Not signed in",
    probeReasons[probe.reason],
    `${probe.kind === "navigation" ? "Navigation" : "Probe"}: ${probe.path ?? "Unconfigured route"} · ${probe.status === null ? "No HTTP status" : `HTTP ${probe.status}`} · ${probe.at ?? "Not yet checked"}`,
    probe.getProbe && `GET probe: ${probe.getProbe.path} · ${probe.getProbe.status === null ? "No HTTP status" : `HTTP ${probe.getProbe.status}`} · ${probe.getProbe.at}.`,
    `Browser markers: ${probe.readySelector} ${probe.readyMatched ? "matched" : "not matched"}; ${probe.timeoutMarker} ${probe.timeoutMatched ? "matched" : "not matched"}.`,
    probe.negativeMatched?.length && `Signed-out markers matched: ${probe.negativeMatched.join(", ")}.`,
    evidence.attestation && `Operator-attested at ${evidence.attestation.at}.`,
  ].filter(Boolean).join(" ");
  if (node.textContent !== result) node.textContent = result;
}

/** Returns vnc Panel. */
export function vncPanel(summary, session, act, embedded = false) {
  if (!session.canLaunch) return;
  const panel = el(embedded ? "section" : "details", undefined, "vnc-panel");
  const status = el("p", embedded ? "Waiting to connect…" : "Open this panel to connect to the browser.",
    embedded ? "connection-chip" : "muted");
  status.setAttribute("role", "status");
  const screen = el("div", undefined, "vnc-screen");
  const resume = el("button", "Resume Run");
  resume.type = "button";
  resume.disabled = !summary.availableActions?.includes("resume");
  resume.addEventListener("click", async () => {
    resume.disabled = true;
    try { await act("resume", summary.stateVersion); }
    finally { resume.disabled = false; }
  });
  let client;
  let sequence = 0;
  const reconnect = vncReconnect(() => void connect());
  const disconnect = () => { reconnect.cancel(); sequence++; client?.disconnect(); client = undefined; };
  function unavailable(message) {
    status.dataset.connected = "false";
    const open = panel.isConnected && (embedded || panel.open);
    status.textContent = open && reconnect.schedule() ?
      "Disconnected from the run browser. Reconnecting…" : message;
    if (embedded) retry.hidden = false;
  }
  async function connect() {
    disconnect();
    if ((!embedded && !panel.open) || !panel.isConnected || summary.vncRecovering || !summary.vncAvailable) return;
    const current = sequence;
    status.textContent = "Connecting to the browser…";
    status.dataset.connected = "false";
    let socket;
    try {
      const { default: RFB } = await import("/novnc/core/rfb.js");
      if (sequence !== current || !panel.isConnected) return;
      const url = new globalThis.URL(`/api/runs/${encodeURIComponent(summary.id)}/vnc/ws`, globalThis.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      socket = new globalThis.WebSocket(url.href, ["binary"]);
      client = new RFB(screen, vncChannel(socket));
      client.scaleViewport = true;
      client.addEventListener("connect", () => {
        if (sequence !== current) return;
        reconnect.reset();
        status.textContent = "Connected to the run browser.";
        status.dataset.connected = "true";
        retry.hidden = true;
      });
      client.addEventListener("disconnect", () => {
        if (sequence !== current) return;
        unavailable(embedded ? "Disconnected from the run browser." : "Disconnected. Reopen the panel to reconnect.");
      });
    } catch (error) {
      socket?.close();
      if (sequence !== current || !panel.isConnected) return;
      const detail = error instanceof Error && error.message ? ` ${error.message.slice(0, 300)}` : "";
      unavailable(`The browser display is unavailable.${detail}`);
    }
  }
  const retry = Object.assign(el("button", "Reconnect"), { type: "button", hidden: true });
  retry.addEventListener("click", () => { reconnect.reset(); retry.hidden = true; void connect(); });
  const observer = new globalThis.MutationObserver(() => {
    if (!panel.isConnected) { disconnect(); observer.disconnect(); }
  });
  observer.observe(globalThis.document.querySelector(embedded ? "#detail" : "#run-inspector"), { childList: true });
  if (summary.vncRecovering) status.textContent = "Recovering display";
  else if (!summary.vncAvailable) status.textContent = "No live browser display is available for this run.";
  if (embedded) {
    const display = el("div", undefined, "signin-display");
    display.append(status, screen, retry);
    const help = el("aside", undefined, "signin-help");
    const instructions = el("ol");
    for (const note of ["Click inside the browser display to focus it.", "Use the legacy application or its SSO page to sign in.",
      "When TransForge detects sign-in, select Resume Run."])
      instructions.append(el("li", note));
    help.append(el("h3", "How to sign in"), instructions, el("p", "Enter credentials only in the remote legacy browser.", "muted"));
    const verdict = el("p", undefined, "signin-verdict");
    verdict.setAttribute("role", "status");
    updateSignInVerdict(verdict, summary.legacySignIn, signInVerified(summary));
    help.append(verdict);
    if (!summary.vncAvailable && !summary.vncRecovering) screen.append(el("p", "Waiting for a live browser display.", "muted"));
    const footer = el("footer", undefined, "step-footer");
    const statusText = summary.runStatus === "resuming_legacy" ? "Resume accepted." :
      resume.disabled ? "Resume is available after sign-in is detected." : "Sign-in detected.";
    footer.append(el("p", statusText, "muted"), resume);
    if (summary.legacySignIn?.probe && ["waiting_auth", "ready"].includes(summary.runStatus)) {
      const attest = Object.assign(el("button", "I’m signed in"), { type: "button" });
      attest.addEventListener("click", async () => {
        attest.disabled = true;
        try { await act("attest-sign-in", summary.stateVersion); }
        finally { attest.disabled = false; }
      });
      footer.append(attest);
    }
    const layout = el("div", undefined, "signin-layout");
    layout.append(display, help);
    panel.append(layout, footer);
    globalThis.queueMicrotask(() => void connect());
    return panel;
  }
  panel.addEventListener("toggle", () => void connect());
  panel.append(el("summary", summary.runStatus === "waiting_auth" ? "Open VNC & Sign In" :
    summary.runStatus === "ready" ? "Sign-in detected · Resume Run" : "VNC Client Login"), status, screen, resume);
  if (summary.runStatus === "ready") panel.open = true;
  return panel;
}
