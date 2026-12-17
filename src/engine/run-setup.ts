// Prepares run repositories and validates conversion mode prerequisites.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runnerPlatform } from "../agents/runner-platform.ts";
import type { BrowserBlocks } from "../blocks/browser.ts";
import type { Esb } from "../esb/index.ts";
export { freezeParityThreshold, recordParityThreshold, withoutParityThreshold } from "./parity-threshold.ts";
import { conversionFormSecret } from "../project/legacy-auth.ts";
import type { resolveProject } from "../project/resolve.ts";
import type { Project } from "../project/schema.ts";
import { gitAsync, removeTree } from "./fsutil.ts";
import { remoteTarget } from "./publish-target.ts";
import { recordParityThreshold } from "./parity-threshold.ts";
import { frozenScaling, recordScaling } from "./scaling.ts";
import { cloneSource } from "./source-bundle.ts";
import type { RunArgs, Stage } from "./types.ts";

/** Makes the run's frozen scaling features available to stages. */
export async function attachScaling<T extends { project: Pick<Project, "scaling"> }>(stage: Stage, resolved: T, runDir: string) {
  stage.scaling = await frozenScaling(runDir, resolved.project.scaling);
  return resolved;
}

/** Records the settings a run froze at start: its parity threshold and scaling. */
export async function recordRunSettings(runDir: string, resolved: Parameters<typeof recordParityThreshold>[1], stage: Pick<Stage, "scaling">) {
  await recordParityThreshold(runDir, resolved);
  if (stage.scaling) await recordScaling(runDir, stage.scaling);
}

export const workerPreflightStep = "worker:crossplane-preflight";

/** Keeps worker preflight in the durable timeline of newly queued runs. */
export function runWorkerPreflight(esb: Esb, preflight = runnerPlatform.preflight) {
  return esb.step(workerPreflightStep, preflight);
}

/** Records evidence for a read-only, unauthenticated baseline before conversion. */
export async function maybeRecordSpiderBaseline(stage: Pick<Stage, "run">, blocks: BrowserBlocks,
  runDir: string, resolved: ReturnType<typeof resolveProject>, options: RunArgs["options"]) {
  const { playbook, project } = resolved;
  if (!playbook.parityEngines?.includes("spider") || project.legacyAuth || options?.modes.sourceOnly ||
      options?.operator?.authMode === "interactive-novnc") return;
  if (options?.oldApplicationUrl && options.oldApplicationUrl !== project.oldApplicationUrl) return;
  const url = URL.parse(project.oldApplicationUrl ?? "");
  const readOnlyPaths = project.parityReadOnlyPaths;
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !readOnlyPaths?.length) return;
  const approvedHosts = (process.env.TF4_CONSOLE_LEGACY_HOSTS ?? "").split(",").map(host => host.trim().toLowerCase());
  if (!approvedHosts.includes(url.host)) return;
  if (!blocks.spiderBaseline) throw new Error("The selected runtime does not support spider evidence.");
  const recordBaseline = blocks.spiderBaseline.bind(blocks);
  await stage.run("parity:spider-baseline", () => recordBaseline({
    origin: url.origin, entry: url.pathname, readOnlyPaths: [...new Set([url.pathname, ...readOnlyPaths])],
  }, path.join(runDir, "parity-evidence")));
}

/** Prepares the frozen source and target checkout. */
export async function prepare(runDir: string, source: Project["source"], targetRepo: string, branch: string, preserveSession: boolean) {
  if (preserveSession) await Promise.all(["source", "target"].map(dir => removeTree(path.join(runDir, dir))));
  else await removeTree(runDir);
  await mkdir(runDir, { recursive: true });
  await cloneSource(runDir, source);
  const remote = remoteTarget(targetRepo);
  if (remote) await gitAsync(runDir, ["init", "--quiet", "-b", branch, "target"]);
  else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(targetRepo)) throw new Error("Unsupported target repository protocol.");
    await mkdir(path.dirname(targetRepo), { recursive: true });
    if (!await import("node:fs").then(fs => fs.existsSync(targetRepo)))
      await gitAsync(path.dirname(targetRepo), ["init", "--quiet", "--bare", "-b", branch, targetRepo]);
    await gitAsync(runDir, ["clone", "--quiet", targetRepo, "target"]);
  }
  const target = path.join(runDir, "target");
  if (remote || (!await gitAsync(target, ["branch", "--list", branch]) && !await gitAsync(target, ["ls-remote", "--heads", "origin", branch]))) {
    await gitAsync(target, ["checkout", "--quiet", "-B", branch]);
    await writeFile(path.join(target, ".gitignore"), "node_modules\n");
    await gitAsync(target, ["add", "-A"]);
    await gitAsync(target, ["commit", "--quiet", "-m", "tf4: initial commit"]);
    if (!remote) await gitAsync(target, ["push", "--quiet", "origin", branch]);
  }
}

/** Validates enterprise and local conversion prerequisites. */
export function runMode(resolved: ReturnType<typeof resolveProject>, options: RunArgs["options"], env = process.env) {
  const auth = resolved.project.legacyAuth;
  if (auth && (options?.operator?.authMode !== "interactive-novnc" ||
    options.oldApplicationUrl !== resolved.project.oldApplicationUrl))
    throw new Error("The legacy authentication profile requires interactive noVNC at the configured URL.");
  if (auth?.type === "form" && !conversionFormSecret({ ...resolved.project, legacyAuth: auth }, env))
    throw new Error("The legacy form credential binding is not approved.");
  const remote = remoteTarget(resolved.project.target.repo);
  const parity = resolved.playbook.interactiveParity;
  const base = parity?.remoteOnly && !remote && options?.operator?.authMode !== "interactive-novnc" ? undefined : parity;
  const interactive = base && { ...base, minSsim: resolved.project.parityThreshold?.minSsim ?? base.minSsim };
  const nfr = resolved.playbook.spec?.nfrSchema;
  const sourceOnly = options?.modes.sourceOnly && resolved.project.sourceOnly;
  if (options?.modes.deferParity && (!sourceOnly || !interactive || !resolved.project.sessionReadySelector ||
      options.operator?.authMode !== "interactive-novnc" || !resolved.project.parityReadOnlyPaths?.length))
    throw new Error("Convert now, parity later requires source-only and an interactive parity configuration.");
  if (options?.modes.sourceOnly && (!sourceOnly || !remote || !nfr || !resolved.playbook.tracks ||
      !options.operator || !options.modes.strictTwinParity || !options.modes.sameLookAndFeel ||
      !options.modes.salvageAndDomainGraph || options.modes.liveReplay))
    throw new Error("Source-only requires an enabled enterprise project, all static checks, and live replay off.");
  if (!sourceOnly && (interactive || remote) &&
    (!interactive || options?.operator?.authMode !== "interactive-novnc" || !resolved.project.parityReadOnlyPaths?.length ||
      !options.modes.strictTwinParity || !options.modes.sameLookAndFeel || !options.modes.salvageAndDomainGraph))
    throw new Error("Remote conversion requires a configured interactive browser, reviewed read-only paths, and all parity gates.");
  return { interactive, remote, nfr, sourceOnly };
}
