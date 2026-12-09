// Handles project configuration and run launch requests.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { models } from "../engine/run-options.ts";
import type { TwinCandidateDriver } from "../engine/twin-generation.ts";
import { approvedForm } from "../project/legacy-auth.ts";
import { runDirectory, runId } from "./artifacts.ts";
import { canAct, type Identity } from "./auth.ts";
import { getLegacyDecisions, legacyDecisionUpdate, saveLegacyDecisions } from "./legacy-decisions.ts";
import { createProject, launchAgent, launchImageConfigured, launchProject, matchingLaunch, onboardingCatalog, permittedBaseline, permittedTarget, saveProject } from "./onboarding.ts";
import { timeline, type catalog, type runRuntime } from "./runtime.ts";
import { body, type JsonRouteResponse } from "./server-http.ts";
import type { ConsoleVerifier } from "./verifier-config.ts";

type ProjectRoutes = {
  repo: string;
  runs: string;
  env: NodeJS.ProcessEnv;
  verifier?: ConsoleVerifier;
  profiles: Awaited<ReturnType<typeof catalog>>;
  drivers: ReadonlyMap<string, TwinCandidateDriver>;
  start: ReturnType<typeof runRuntime>["start"];
};
const startProfile = z.strictObject({ profile: z.string().min(1).max(64) });

async function launchRun(req: IncomingMessage, user: Identity,
  { profiles, start: startRun, repo, env, drivers }: ProjectRoutes): Promise<JsonRouteResponse> {
  if (!canAct(user, "launch")) return [403, { error: "This role cannot start runs." }];
  const input = await body(req);
  const requested = startProfile.safeParse(input);
  const profile = requested.success && profiles.find(profile => profile.id === requested.data.profile);
  if (profile) return [202, { id: await startRun(profile) }];
  const launch = launchProject.safeParse(input);
  if (!launch.success) return [400, { error: "Select a project, playbook, and supported agent and models." }];
  const { project: projectId, playbook: playbookId, ...options } = launch.data;
  const unavailable = options.modes.legacyRuntimeUnavailable;
  const oldApplicationUrl = options.oldApplicationUrl && permittedBaseline(options.oldApplicationUrl, env);
  const [selection, agent] = await Promise.all([matchingLaunch(repo, projectId, playbookId, env.TF4_PROJECTS_DIR), launchAgent(repo)]);
  if (!selection || (!unavailable && !oldApplicationUrl) || (options.oldApplicationUrl && !oldApplicationUrl))
    return [400, { error: "Choose a matching project and playbook and an allowlisted Old Application URL." }];
  if (unavailable && (!selection.allowUnavailableLegacyRuntime || !options.modes.salvageAndDomainGraph ||
      !drivers.get(selection.formDriver ?? "")?.validateTarget ||
      options.modes.sourceOnly || options.modes.deferParity || options.modes.liveReplay || options.operator?.authMode === "interactive-novnc"))
    return [400, { error: "Legacy runtime unavailable requires an enabled twin playbook, target validation and schema salvage." }];
  if (!unavailable && selection.legacyAuth && oldApplicationUrl !== selection.oldApplicationUrl)
    return [400, { error: "Use the legacy URL registered with this authentication profile." }];
  if (selection.legacyAuth?.type === "sso" && options.operator?.authMode !== "interactive-novnc")
    return [400, { error: "Select Interactive noVNC Login for this SSO project." }];
  if (!unavailable && selection.legacyAuth?.type === "form" && (!drivers.get(selection.formDriver ?? "")?.formAuth ||
      !approvedForm({ ...selection, legacyAuth: selection.legacyAuth, deployment: { driver: selection.formDriver } }, env)))
    return [400, { error: "The legacy form credential binding is not approved." }];
  if (selection.kind === "twin" && (options.primary !== models.primary || options.secondary !== models.secondary))
    return [400, { error: "Use the primary generation model and secondary validation model for twin runs." }];
  if (options.operator?.computeProfile === "cloud-burst")
    return [503, { error: "The cloud-burst worker is not ready. Choose dev-local." }];
  if (selection.target?.startsWith("https://") && !permittedTarget(selection.target, env))
    return [400, { error: "The target repository is not allowlisted." }];
  if (options.modes.sourceOnly && (!selection.sourceOnly || !selection.target?.startsWith("https://") ||
      !options.modes.strictTwinParity || !options.modes.sameLookAndFeel || !options.modes.salvageAndDomainGraph || options.modes.liveReplay))
    return [400, { error: "Source-only requires an enabled enterprise project, all static checks, and live replay off." }];
  if (options.modes.deferParity && (!options.modes.sourceOnly || !selection.sessionReadySelector ||
      options.operator?.authMode !== "interactive-novnc"))
    return [400, { error: "Convert now, parity later requires source-only and Interactive noVNC Login for later." }];
  if (!options.modes.sourceOnly && options.operator?.authMode === "interactive-novnc" &&
      (!selection.sessionReadySelector || env.TF4_BROWSER_VNC !== "1" ||
        !await launchImageConfigured("tf4/agent-controller-browser:0.1.0", env) ||
        !await launchImageConfigured("tf4/agent-vnc:0.1.0", env)))
    return [503, { error: "Interactive authentication requires a project sessionReadySelector and a ready noVNC controller." }];
  if (!agent?.image || !await launchImageConfigured(agent.image, env)) return [503, { error: "The Codex worker image is not configured or available." }];
  return [202, { id: await startRun(selection, { ...options, oldApplicationUrl }) }];
}

async function projectDecisions(req: IncomingMessage, url: URL, user: Identity, id: string,
  { repo, runs }: ProjectRoutes): Promise<JsonRouteResponse> {
  if (!canAct(user, "approve")) return [403, { error: "Only approvers can manage legacy decisions." }];
  if (req.method === "GET") {
    const run = runId.safeParse(url.searchParams.get("run"));
    const runRoot = run.success && (await timeline(repo, run.data))?.project === id ? await runDirectory(runs, run.data) : undefined;
    const view = await getLegacyDecisions(repo, id, runRoot);
    return view ? [200, view] : [404, { error: "Legacy project not found." }];
  }
  const input = legacyDecisionUpdate.safeParse(await body(req, 1_500_000));
  if (!input.success) return [400, { error: "Invalid legacy decisions. Check the required formats and remove duplicates." }];
  const result = await saveLegacyDecisions(repo, id, input.data);
  if (result.status === "conflict") return [409, { error: "Project changed. Reload its decisions before saving." }];
  if (result.status === "missing") return [404, { error: "Legacy project not found." }];
  return [200, result];
}

/** Matches project and launch routes after authentication. */
export async function projectRoutes(req: IncomingMessage, url: URL, user: Identity,
  deps: ProjectRoutes): Promise<JsonRouteResponse | undefined> {
  const { repo, env, verifier, profiles } = deps;
  if (url.pathname === "/api/onboarding" && req.method === "GET") {
    if (!canAct(user, "launch")) return [403, { error: "This role cannot launch projects." }];
    const catalog = await onboardingCatalog(repo, env);
    return [200, verifier ? { ...catalog, liveReplay: { configured: true, missing: [],
      cluster: verifier.cluster, snapshotConfigured: Boolean(verifier.snapshot) } } : catalog];
  }
  if (url.pathname === "/api/projects" && req.method === "POST") {
    if (!canAct(user, "launch")) return [403, { error: "This role cannot create projects." }];
    const request = createProject.safeParse(await body(req, 32_768));
    const saved = request.success && await saveProject(repo, request.data, env, undefined, deps.drivers);
    if (request.success && saved === "created") return [201, { id: request.data.name }];
    if (saved === "exists") return [409, { error: "A project with this name already exists." }];
    return [400, { error: "Invalid project definition, incompatible launch settings, or repository/baseline outside the operator allowlist." }];
  }
  const id = /^\/api\/projects\/([a-z][a-z0-9-]{0,39})\/legacy-decisions$/.exec(url.pathname)?.[1];
  if (id && (req.method === "GET" || req.method === "POST")) return projectDecisions(req, url, user, id, deps);
  if (url.pathname === "/api/catalog" && req.method === "GET")
    return [200, profiles.map(({ id, label, projectName, playbookTitle }) => ({ id, label, projectName, playbookTitle }))];
  if (url.pathname === "/api/runs" && req.method === "POST") return launchRun(req, user, deps);
}
