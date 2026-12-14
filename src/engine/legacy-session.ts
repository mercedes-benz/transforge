// Implements legacy session.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { withAgentAdmission } from "../agents/cluster-admission.ts";
import { agentNamespace, agentRunManifest, agentRunName, kubectl } from "../agents/crossplane.ts";
import { currentLegacySession } from "../console/legacy-session.ts";
import { conversionFormSecret } from "../project/legacy-auth.ts";
import type { Project } from "../project/schema.ts";
import type { ParityScreen } from "../project/parity-schema.ts";
import type { NewRunOptions } from "./run-options.ts";
import type { Stage } from "./types.ts";
import { recordSignInVision } from "./legacy-signin-vision.ts";

const jobTimeout = 7200;
const startupGraceMs = 60_000;
const browserJob = z.object({ status: z.object({
  startTime: z.iso.datetime().optional(),
  active: z.number().optional(),
  conditions: z.array(z.object({ type: z.string(), status: z.string() })).optional(),
}).optional() });
type LegacyBrowser = { name: string; turn: string; launchedAt: number };
type LegacyProject = Pick<Project, "name" | "oldApplicationUrl" | "legacyAuth" | "sessionForm" | "sessionReadySelector" | "sessionEntryPath" | "sessionNegativeSelectors" | "sessionProtectedRoutes" |
  "sessionGetProbe" | "sessionVisionSelector" | "parityReadOnlyPaths" | "navigation" | "crawlClicks">;

async function startLegacySession(runsRoot: string, runDir: string, project: LegacyProject, options: NewRunOptions,
  attempt: number, control: typeof kubectl): Promise<LegacyBrowser> {
  const settings = options.operator;
  if (settings?.authMode !== "interactive-novnc" || !project.sessionReadySelector)
    throw new Error("Interactive authentication requires a project session-ready selector.");
  const auth = project.legacyAuth;
  const formSecretName = auth?.type === "form" && conversionFormSecret({ ...project, legacyAuth: auth }, process.env);
  if (auth?.type === "form" && (!formSecretName || options.oldApplicationUrl !== project.oldApplicationUrl))
    throw new Error("The legacy form credential binding is not approved.");
  const number = String(attempt).padStart(3, "0");
  const turn = `${number}-legacy-session`;
  const directory = path.join(runDir, "agent", turn);
  await Promise.all(["input", "output", "workspace"].map(dir => mkdir(path.join(directory, dir), { recursive: true })));
  await chmod(path.join(directory, "output"), 0o777);
  await writeFile(path.join(directory, "input/task.json"), JSON.stringify({
    label: "legacy-session", budgets: { perTurnRawTokens: 1 }, baseline: options.oldApplicationUrl,
    marker: settings.sessionTimeoutPattern, readySelector: project.sessionReadySelector, keepaliveMinutes: settings.keepaliveMinutes,
    negativeSelectors: project.sessionNegativeSelectors, protectedRoutes: project.sessionProtectedRoutes, getProbe: project.sessionGetProbe,
    entryPath: project.sessionEntryPath, navigation: project.navigation, crawlClicks: project.crawlClicks, visionSelector: project.sessionVisionSelector,
    readOnlyPaths: project.parityReadOnlyPaths ?? [], form: formSecretName ? project.sessionForm : undefined,
    publicEntry: auth ? undefined : true,
  }));
  const name = agentRunName(path.basename(runDir), number);
  const namespace = agentNamespace();
  const claim = agentRunManifest({ name, namespace, runtime: "legacy-browser", image: "tf4/agent-controller-browser:0.1.0",
    runDir: path.relative(runsRoot, directory), timeoutSeconds: jobTimeout, rawTokenBudget: 1, env: {}, vnc: true,
    formSecretName: formSecretName || undefined });
  await withAgentAdmission(namespace, name, control, () =>
    control(["apply", "-f", "-", "--request-timeout=10s"], JSON.stringify(claim)));
  return { name, turn, launchedAt: Date.now() };
}

async function waitForBrowserAuth(runDir: string, browser: LegacyBrowser, control: typeof kubectl) {
  for (;;) {
    const raw = await control(["-n", agentNamespace(), "get", "job", `${browser.name}-job`, "--ignore-not-found",
      "-o", "json", "--request-timeout=5s"]).catch(() => undefined);
    if (raw !== undefined) {
      const job = raw.trim() ? browserJob.parse(JSON.parse(raw)) : undefined;
      const status = job?.status;
      const start = status?.startTime ? Date.parse(status.startTime) : undefined;
      if (status?.conditions?.some(({ type, status }) => status === "True" &&
          ["Failed", "FailureTarget", "Complete", "SuccessCriteriaMet"].includes(type)) ||
          Date.now() >= (start ?? browser.launchedAt) + (start === undefined ? startupGraceMs : jobTimeout * 1000 + startupGraceMs))
        return false;
      if (start !== undefined && status?.active &&
          await currentLegacySession(runDir, browser.turn).then(state =>
            state?.state === "active" && Date.parse(state.at) >= start)) return true;
    }
    await delay(2000);
  }
}

async function retryBrowserControl(control: typeof kubectl, args: string[], input?: string) {
  for (;;) {
    try { return await control(args, input); }
    catch { await delay(2000); }
  }
}

/** Returns await Initial Legacy Sign In. */
export async function awaitInitialLegacySignIn(stage: Pick<Stage, "run">, runsRoot: string, runDir: string,
  project: LegacyProject, options: NewRunOptions, onBrowser: (name: string) => void,
  waiting: (attempt: number) => Promise<unknown>, control = kubectl) {
  let previous: LegacyBrowser | undefined;
  for (let attempt = 1; ; attempt++) {
    const stopped = previous;
    if (stopped) await waiting(attempt);
    const browser = await stage.run(`legacy:browser-${attempt}`, async () => {
      const replace: typeof kubectl = (args, input) => retryBrowserControl(control, args, input);
      if (stopped) await replace(["-n", agentNamespace(), "delete", "agentrun", stopped.name, "--ignore-not-found", "--wait=false", "--request-timeout=10s"]);
      return startLegacySession(runsRoot, runDir, project, options, attempt, stopped ? replace : control);
    });
    onBrowser(browser.name);
    if (await stage.run(`legacy:sign-in-${attempt}`, () => waitForBrowserAuth(runDir, browser, control))) {
      if (project.sessionVisionSelector) await stage.run(`legacy:sign-in-vision-${attempt}`, () => recordSignInVision(runsRoot, runDir, browser.turn,
        () => requestLegacy(browser.name, "signin-snapshot"), async () => (await currentLegacySession(runDir, browser.turn))?.probe));
      return;
    }
    if (project.legacyAuth?.type === "form") throw new Error("The legacy form session did not become active.");
    previous = browser;
  }
}

/** Wait For Legacy Sign In. */
export async function waitForLegacySignIn(runDir: string, name: string) {
  const deadline = Date.now() + 7_320_000;
  while (Date.now() < deadline) {
    const phase = await kubectl(["-n", agentNamespace(), "get", "agentrun", name, "-o", "jsonpath={.status.phase}"]);
    if (["Failed", "Succeeded"].includes(phase.trim())) throw new Error("The legacy browser session expired.");
    if ((await currentLegacySession(runDir))?.state === "active") return true;
    await delay(2000);
  }
  throw new Error("The legacy browser session expired.");
}

const controllerRequest = `
import { readFileSync } from "node:fs";
try {
  const path = process.argv[1];
  const response = await fetch("http://127.0.0.1:3771/" + path, {
    method: "POST", headers: { "x-tf4-controller": "1" }, body: readFileSync(0),
    signal: AbortSignal.timeout(path === "discover" ? 5_100_000 : 40_000),
  });
  console.log(JSON.stringify({ status: response.status, evidence: response.ok && path !== "finish" ? await response.json() : null }));
} catch { process.exitCode = 1; }
`;

/** Describes replay Request. */
export type ReplayRequest = (ParityScreen & { layout?: boolean }) |
  { kind: "rendered-get"; legacyPath: string; read: string; messages: string } |
  { kind: "mutation"; legacyPath: string; method: string; body: string; bodySha256: string; contentType: string };

function legacyTransportDiagnostic(error: unknown) {
  if (typeof error !== "object" || error === null || !("stderr" in error) || typeof error.stderr !== "string") return "";
  // Kubectl can mix remote process output into stderr. Never copy arbitrary text into evidence.
  const stderr = error.stderr.slice(0, 4096);
  if (/forbidden.*cannot (?:get|create) resource "pods\/exec"/i.test(stderr))
    return 'kubectl: Forbidden (cannot access pods/exec)';
  if (/Error from server \(Forbidden\)/i.test(stderr)) return "kubectl: Forbidden";
  if (/Error from server \(NotFound\)/i.test(stderr)) return "kubectl: NotFound";
  if (/unable to upgrade connection:.*container not found/i.test(stderr)) return "kubectl: exec container not found";
  if (/timed out|context deadline exceeded|i\/o timeout/i.test(stderr)) return "kubectl: connection timed out";
  if (/connection refused/i.test(stderr)) return "kubectl: connection refused";
  if (/unable to upgrade connection/i.test(stderr)) return "kubectl: unable to upgrade connection";
  if (/command terminated with exit code \d+/i.test(stderr)) return "kubectl: remote command failed";
  return stderr.trim() ? "kubectl: unrecognized error (stderr omitted)" : "";
}

function legacyTransportError(error: unknown) {
  const diagnostic = legacyTransportDiagnostic(error);
  return new Error(`Legacy session controller did not return evidence.${diagnostic ? ` ${diagnostic}.` : ""}`);
}

/** Request Legacy. */
export async function requestLegacy(name: string, operation: "capture" | "discover" | "finish" | "replay-capture" | "attest-sign-in" | "signin-snapshot",
  input?: ReplayRequest | { selectors: string[]; paths: string[]; pageLimit?: number }, control = kubectl) {
  try {
    const pod = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).parse((await control(["-n", agentNamespace(), "get", "pods",
      "-l", `batch.kubernetes.io/job-name=${name}-job,tf4.transforge.io/runtime=legacy-browser`,
      "--field-selector=status.phase=Running", "-o", "jsonpath={.items[0].metadata.name}"])).trim());
    for (let attempt = 0; ; attempt++) {
      const stdout = await control(["-n", agentNamespace(), "exec", "-i", pod, "-c", "agent", "--",
        "node", "--input-type=module", "-e", controllerRequest, operation], JSON.stringify(input ?? {}));
      const result = z.object({ status: z.number(), evidence: z.unknown() }).parse(JSON.parse(stdout));
      if ((operation !== "replay-capture" && operation !== "attest-sign-in") || result.status !== 429 || attempt === 11) return result;
      await delay(1000);
    }
  } catch (error) {
    throw legacyTransportError(error);
  }
}

/** Stop Legacy Session. */
export async function stopLegacySession(name: string) {
  try {
    if ((await requestLegacy(name, "finish")).status === 204)
      await kubectl(["-n", agentNamespace(), "wait", "--for=condition=Complete", `job/${name}-job`, "--timeout=15s"]);
  } catch { /* cleanup is still required if the browser did not exit cleanly */ }
  await kubectl(["-n", agentNamespace(), "delete", "agentrun", name, "--ignore-not-found", "--wait=false"]);
}

/** Returns watch Legacy Alerts. */
export function watchLegacyAlerts(runDir: string, address?: string) {
  const url = address && URL.parse(address);
  if (!url || url.protocol !== "https:" || url.username || url.password) return () => {};
  const announced = new Set<string>();
  const timer = setInterval(() => void (async () => {
    const event = await currentLegacySession(runDir);
    if (event?.state !== "waiting_auth" || announced.has(event.at)) return;
    announced.add(event.at);
    await fetch(url.href, { method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json" }, body: JSON.stringify({ runId: path.basename(runDir), state: "waiting_auth" }) });
  })().catch(() => {}), 1000);
  return () => clearInterval(timer);
}
