// Serves the Console UI and authenticated workflow APIs.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createServer } from "node:http";
import path from "node:path";
import { z } from "zod";
import { twinDrivers } from "../../projects/twin-drivers.ts";
import { runAssetReceipt } from "../agents/asset-receipt.ts";
import { consoleBranding, executionPolicy } from "../config/env.ts";
import { runQueueDepth } from "../esb/run-queue.ts";
import { artifacts, containedFile, reportList, runDirectory, runId, runStatus } from "./artifacts.ts";
import { canAct, consoleAuth } from "./auth.ts";
import { clusterCapacity } from "./capacity.ts";
import { currentLegacySession, legacyStatus } from "./legacy-session.ts";
import { deferredParityWaiting, deferredPromotionWaiting } from "../engine/deferred-parity.ts";
import { sourceOnlyWaiting } from "../engine/source-only.ts";
import { localNfrDelegation } from "./nfr-contract.ts";
import { loadConsoleVerifier } from "./verifier-config.ts";
import { consolePlaybooks } from "./metadata.ts";
import { jobMetrics } from "./metrics.ts";
import { projectRoutes } from "./project-routes.ts";
import { readinessRoute } from "./readiness.ts";
import { runActionRoute } from "./run-action-route.ts";
import { runEvents } from "./run-events.ts";
import { runReviewRoutes } from "./run-review-routes.ts";
import { body, send, sendFile } from "./server-http.ts";
import { runConsole } from "./server-main.ts";
import { catalog, runRuntime, timeline, workflowOwner, workflows } from "./runtime.ts";
import { site } from "./site.ts";
import { approveVersionedRun, runSummary, serializeSummary } from "./summary.ts";
import { editorProxy } from "./takeover-editor-proxy.ts";
import { apiRunId, configuredTenantAccess, projectOwner } from "./tenant-access.ts";
import { canStartTakeover, takeoverCaptureWarning, takeoverRoute } from "./takeover-route.ts";
import { vncAllowedOrigins, vncDisplay, vncOriginAllowed, vncUpgrade } from "./vnc.ts";
export { actor } from "./auth.ts";
const approval = z.strictObject({ reason: z.string().trim().min(1).max(500), stateVersion: z.string().max(64).optional() });
const portSchema = z.coerce.number().int().min(1024).max(65535);
/** Start Console. */
export async function startConsole(env = process.env, listenPort?: number, capacity = clusterCapacity(env)) {
  const repo = process.cwd();
  const runs = path.resolve(env.TF4_RUNS_DIR ?? "runs");
  const profiles = await catalog(repo, env.TF4_CONSOLE_CATALOG);
  const playbooks = await consolePlaybooks(repo);
  const { models } = executionPolicy(env.TF4_EXECUTION_POLICY);
  const branding = consoleBranding(env);
  const external = (file?: string) => file?.startsWith("https://") ? " " + new URL(file).origin : "";
  const auth = consoleAuth(env);
  const tenant = configuredTenantAccess(env);
  const owner = (file: string) => projectOwner(repo, file, env.TF4_PROJECTS_DIR, env);
  const runProject = async (id: string) => {
    const persisted = await workflowOwner(repo, id, env.TF4_PROJECTS_DIR, env);
    if (persisted) return persisted.outsideCatalog ? null : persisted.project;
    const queued = await runtime.queuedOwner(id);
    if (queued) return queued.outsideCatalog ? null : queued.project;
    const owners = new Set(profiles.filter(profile => profile.history.includes(id)).map(profile => owner(profile.project)));
    if (owners.size === 1) return [...owners][0];
  };
  const canReadRun = async (user: NonNullable<Awaited<ReturnType<typeof auth.authenticate>>>, id: string) => {
    if (!tenant.scoped && !env.TF4_CATALOG_TENANT) return true;
    const project = await runProject(id);
    return project !== null && tenant.allows(user, project);
  };
  const events = runEvents(repo, auth, tenant.allows, env.TF4_PROJECTS_DIR, env);
  const signInLabel = env.TF4_CONSOLE_OIDC_PROVIDER_LABEL?.trim() || "Sign in with SSO";
  const host = z.string().trim().min(1).parse(env.TF4_CONSOLE_HOST ?? "127.0.0.1");
  if (auth.mode === "local" && !["127.0.0.1", "::1", "localhost"].includes(host))
    throw new Error("Console development bypass requires a loopback host.");
  const extraVncOrigins = vncAllowedOrigins(env.TF4_CONSOLE_ALLOWED_ORIGINS);
  const delegation = localNfrDelegation(auth.mode, env.TF4_CONSOLE_NFR_DELEGATION);
  const port = listenPort ?? portSchema.parse(env.TF4_CONSOLE_PORT ?? "18306");
  const verifier = await loadConsoleVerifier(runs);
  const runtime = runRuntime(repo, runs, twinDrivers, verifier, env);
  const takeoverEnabled = env.TF4_WORKSPACE_TAKEOVER_FENCE === "1" && env.TF4_CONSOLE_WORKSPACE_TAKEOVER === "1";
  const editorOrigin = takeoverEnabled && auth.mode === "oidc" && env.TF4_CONSOLE_PUBLIC_URL
    ? new URL(env.TF4_CONSOLE_PUBLIC_URL).origin : undefined;
  const takeover = takeoverRoute(repo, takeoverEnabled, auth,
    editorOrigin && env.TF4_WORKSPACE_EDITOR_IMAGE && env.TF4_CONSOLE_NAMESPACE
      ? { runs, origin: editorOrigin, image: env.TF4_WORKSPACE_EDITOR_IMAGE, consoleNamespace: env.TF4_CONSOLE_NAMESPACE }
      : undefined);
  const workspaceEditor = editorOrigin && takeover.lifecycle ? editorProxy(editorOrigin, async (req, id, request) => {
    const user = await auth.authenticate(req);
    if (user && await canReadRun(user, id)) return takeover.editorTarget(req, id, request);
  }) : undefined;
  const projects = { repo, runs, env, profiles, verifier, start: runtime.start, drivers: twinDrivers };
  const queueOnly = env.TF4_CONSOLE_QUEUE_ONLY === "1";
  const metrics = jobMetrics(undefined, !queueOnly);
  let cached: { time: number; reports: ReturnType<typeof reportList> } | undefined;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", `default-src 'self'; img-src 'self' data:${external(branding.logoUrl)}; style-src 'self' 'unsafe-inline'${external(branding.themeCssUrl)}; object-src 'none'; base-uri 'none'; form-action 'self'`);
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/api/health" && req.method === "GET") {
        const version = env.TF4_RELEASE_VERSION ?? env.TF4_WORKER_VERSION;
        return send(res, 200, { version: version && /^[a-zA-Z0-9._-]{1,100}$/.test(version) ? version : "development" });
      }
      if (await auth.route(req, res, url)) return;
      const user = await auth.authenticate(req);
      if (url.pathname === "/api/config" && req.method === "GET") return send(res, 200, { branding });
      if (url.pathname === "/api/session" && req.method === "GET")
        return send(res, 200, { mode: auth.mode, ...(auth.mode === "oidc" && !user && { signInLabel }),
          user, canApprove: !!user && canAct(user, "approve"),
          canOperate: !!user && canAct(user, "operate"), canLaunch: !!user && canAct(user, "launch") });
      const asset = site.get(url.pathname);
      if (asset && req.method === "GET" && (user || auth.mode === "oidc"))
        return await sendFile(res, path.join(repo, "console", asset[0]), asset[1]);
      if (!user) return send(res, 401, { error: "Sign in to access console data." });
      if (url.pathname === "/api/capacity" && req.method === "GET")
        return send(res, 200, await capacity.view(id => canReadRun(user, id), user.role === "admin"));
      const scopedRun = apiRunId(url.pathname);
      if (scopedRun && !await canReadRun(user, scopedRun)) return send(res, 404, { error: "Run not found." });
      const allowedProject = (project?: string) => tenant.allows(user, project);
      const scopedProject = /^\/api\/projects\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1];
      if (scopedProject && !allowedProject(scopedProject)) return send(res, 404, { error: "Project not found." });
      if (url.pathname === "/api/readiness" && tenant.scoped && !allowedProject(url.searchParams.get("project") ?? undefined))
        return send(res, 404, { error: "Project not found." });
      if (await workspaceEditor?.http(req, res)) return;
      const readiness = await readinessRoute(url, req.method, user, repo, env);
      if (readiness) return send(res, ...readiness);
      if (req.method === "GET" && /^\/novnc\/(core|vendor)\/[a-zA-Z0-9/_-]+(?:\.[a-zA-Z0-9_-]+)*\.js$/.test(url.pathname)) {
        const file = await containedFile(path.join(repo, "node_modules", "@novnc", "novnc"), url.pathname.slice("/novnc/".length));
        if (!file) return send(res, 404, { error: "Not found." });
        return await sendFile(res, file, "text/javascript; charset=utf-8");
      }
      const project = await projectRoutes(req, url, user, { ...projects, allowedProject,
        allowedEvidence: async (id, project) => !tenant.scoped && !env.TF4_CATALOG_TENANT ||
          (Boolean(project) && await runProject(id) === project) });
      if (project) return send(res, ...project);
      if (url.pathname === "/api/runs" && req.method === "GET") {
        if (!cached || Date.now() - cached.time > 10_000) cached = { time: Date.now(), reports: reportList(runs) };
        const [reports, active, queued] = await Promise.all([cached.reports, workflows(repo, allowedProject, env.TF4_PROJECTS_DIR, env), runtime.queued()?.catch(() => [])]);
        const listed = new Map(active.map(item => [item.id, { ...item, durable: true }]));
        for (const item of queued ?? []) if (!listed.has(item.id) && await canReadRun(user, item.id)) listed.set(item.id, { ...item, durable: true });
        for (const report of reports) {
          if ((tenant.scoped || env.TF4_CATALOG_TENANT) && !await canReadRun(user, report.id)) continue;
          const persisted = listed.get(report.id);
          listed.set(report.id, { ...report,
            project: persisted?.project ?? profiles.find(profile => profile.history.includes(report.id))?.projectName,
            state: persisted && !["PENDING", "SUCCESS"].includes(persisted.state) ? persisted.state : report.state,
            durable: Boolean(persisted), at: persisted?.at ?? report.at });
        }
        return send(res, 200, [...listed.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 150));
      }
      const [, , pathId, action, extra] = url.pathname.slice(1).split("/");
      const parsedId = runId.safeParse(pathId);
      if (!url.pathname.startsWith("/api/runs/") || extra !== undefined || !parsedId.success)
        return send(res, 404, { error: "Not found." });
      const id = parsedId.data;
      if (action === "events" && req.method === "GET") return await events(req, res, id);
      const editorAction = action && await takeover.lifecycle?.action(req, action, id);
      if (editorAction) return send(res, ...editorAction);
      const workspace = await takeover.start(req, action, id);
      if (workspace) return send(res, ...workspace);
      const command = await runActionRoute(req, action, user, { repo, runs, id, runtime });
      if (command) return send(res, ...command);
      if (action === "approve" && req.method === "POST" && !canAct(user, "approve"))
        return send(res, 403, { error: "Only approvers and administrators can approve assets." });
      const root = await runDirectory(runs, id);
      const review = root && await runReviewRoutes(req, action, user, { repo, root, id, delegation });
      if (review) return send(res, ...review);
      const requested = action === "approve" && req.method === "POST" ? approval.safeParse(await body(req)) : undefined;
      if (requested && !requested.success) return send(res, 400, { error: "An approval reason is required." });
      const state = await timeline(repo, id, env);
      if (tenant.scoped && state) {
        for (const field of ["parentRun", "candidateRun"] as const)
          if (state[field] && !await canReadRun(user, state[field])) delete state[field];
      }
      const waiting = !state ? await runtime.waiting(id) : undefined;
      if (!root && !state && !waiting) return send(res, 404, { error: "Run not found." });
      if (requested?.success) {
        const status = root ? await runStatus(root) : undefined;
        const result = await approveVersionedRun(id, requested.data.stateVersion, state, status, version =>
          runtime.approve(id, "assets", { by: user.subject, reason: requested.data.reason, at: new Date().toISOString() }, version));
        return send(res, result.status, result.body);
      }
      const data = await artifacts(root ?? path.join(runs, ".missing"), true, state?.twinState);
      if (action === "file" && req.method === "GET") {
        const file = url.searchParams.get("name") ?? "";
        const doc = data.docs.includes(file);
        const architecture = data.architecture.some(item => item === file) ||
          ("architectureReports" in data && data.architectureReports.includes(file));
        const source = root && (doc || architecture || data.images.includes(file)) && await containedFile(root, file);
        if (!source) return send(res, 404, { error: "Artifact not found." });
        if (architecture) {
          const html = file.endsWith(".html");
          res.setHeader("Content-Security-Policy", html ? "default-src 'none'; style-src 'unsafe-inline'; sandbox" : "default-src 'none'; sandbox");
          res.setHeader("X-Content-Type-Options", "nosniff");
          if (!html && !file.endsWith(".svg")) res.setHeader("Content-Disposition", `attachment; filename="${path.basename(file)}"`);
          return await sendFile(res, source, file.endsWith(".svg") ? "image/svg+xml" :
            html ? "text/html; charset=utf-8" : file.endsWith(".json") ? "application/json" : "application/xml");
        }
        return await sendFile(res, source, doc ? "text/plain; charset=utf-8" : "image/png");
      }
      const jobs = data.turns.flatMap(turn => turn.job ? [turn.job] : []);
      const profile = profiles.find(profile => profile.history.includes(id) || id.startsWith(`${profile.projectName}-`));
      if (action === "summary" && req.method === "GET") {
        const session = root && state?.state === "PENDING" ? await currentLegacySession(root) : undefined;
        const playbookId = state?.playbookId ?? profile?.playbookId ??
          [...playbooks].find(([, item]) => item.archivedRuns.some(run => run.id === id))?.[0];
        const metadata = playbookId ? playbooks.get(playbookId) : undefined;
        const [rawCounts, sample, queueDepth] = await Promise.all([
          metrics.counts(id), metrics.latest(jobs).catch(() => null), runQueueDepth().catch(() => null),
        ]);
        const counts = rawCounts.workersActive === null && "counts" in capacity && typeof capacity.counts === "function"
          ? await capacity.counts(id).catch(() => rawCounts) : rawCounts;
        const summary = await runSummary({ id, workflow: state, data: { ...data, status: legacyStatus(data.status, session) },
          metadata: !state || metadata?.workflow === state.workflowName ? metadata : undefined,
          counts, sample, models, queueDepth, async loadEvidence(otherId) {
            if (!await canReadRun(user, otherId)) return;
            const other = await runDirectory(runs, otherId);
            return other ? artifacts(other, false) : undefined;
          } });
        const availableActions = canAct(user, "launch") && state?.state === "PENDING" && summary.runStatus === sourceOnlyWaiting ? ["source-only"] :
          canAct(user, "launch") && state?.state === "PENDING" && summary.runStatus === deferredParityWaiting ? ["start-deferred-parity"] :
          canAct(user, "approve") && state?.state === "PENDING" && summary.runStatus === deferredPromotionWaiting ? ["promote"] :
          session?.state === "ready" && canAct(user, "launch") ? ["resume"] :
          state && canAct(user, state.state === "SUSPENDED" ? "launch" : "approve")
          ? await runtime.availableActions(id, root, state.state, summary.stateVersion).catch(() => []) : [];
        const display = env.TF4_BROWSER_VNC === "1" && env.TF4_CONSOLE_PUBLIC_URL !== "" && canAct(user, "launch") ?
          await vncDisplay(id).catch(() => undefined) : undefined;
        const workspaceTakeoverAvailable = await canStartTakeover(req, state, takeoverEnabled, auth);
        return res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
          .end(serializeSummary({ ...summary, ...(waiting && { runStatus: "queued", waiting }), playbookId, availableActions, workspaceTakeoverAvailable,
            workspaceTakeoverWarning: root && workspaceTakeoverAvailable ? await takeoverCaptureWarning(root) : undefined,
            workspaceEditor: root && workspaceTakeoverAvailable ? await takeover.lifecycle?.status(req, id, root) : undefined,
            workspaceTakeoverDenial: workspaceTakeoverAvailable ? await takeover.denial(id) : undefined,
            vncAvailable: display?.state === "ready", vncRecovering: display?.state === "recovering",
            legacySignIn: session && canAct(user, "launch") ? { probe: session.probe, attestation: session.attestation } : undefined }));
      }
      if (!action && req.method === "GET") {
        const links = { ...(profile?.codeUrl ? { "Generated code": profile.codeUrl } : {}),
          ...(profile?.prUrl ? { "Pull request": profile.prUrl } : {}) };
        const [samples, assetReceipt] = await Promise.all([metrics.read(jobs), state ? runAssetReceipt(id) : undefined]);
        return send(res, 200, { id, ...data, workflow: state, metrics: samples, links, assetReceipt });
      }
      return send(res, 405, { error: "Method not allowed." });
    } catch {
      if (!res.headersSent) send(res, 503, { error: "Console data or runtime is temporarily unavailable." });
      else res.end();
    }
  });
  const stopVnc = vncUpgrade(server, auth.authenticate, origin => {
    if (env.TF4_BROWSER_VNC !== "1") return false;
    return vncOriginAllowed(origin, extraVncOrigins, auth.mode === "local", server.address(),
      env.TF4_CONSOLE_PUBLIC_URL ? new URL(env.TF4_CONSOLE_PUBLIC_URL).origin : undefined);
  }, undefined, undefined, undefined, undefined, (req, socket, head) => {
    if (!workspaceEditor?.matches(req)) return false;
    workspaceEditor.upgrade(req, socket, head);
    return true;
  }, canReadRun);
  let reconciling = false;
  const editorExpiry = takeoverEnabled ? setInterval(() => {
    if (reconciling) return;
    reconciling = true;
    void takeover.reconcileEditors().catch(() => {}).finally(() => { reconciling = false; });
  }, 5000).unref() : undefined;
  server.on("close", () => { clearInterval(editorExpiry); capacity.close(); stopVnc(); workspaceEditor?.close(); void Promise.allSettled([runtime.shutdown(), metrics.close()]); });
  if (!queueOnly && env.TF4_CONSOLE_RECOVER_WORKER === "1")
    server.once("listening", () => {
      void runtime.launchWorker().then(() => console.log("Local DBOS worker ready."))
        .catch(() => console.error("Local DBOS worker could not start; check Crossplane and PostgreSQL."));
    });
  return server.listen(port, host);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) runConsole(startConsole);
