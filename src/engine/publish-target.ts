// Implements publish target.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { kubectl } from "../agents/crossplane.ts";
import { retainCandidateBundle } from "./candidate-bundle.ts";
import { changedPaths, git, gitAsync, writeJson } from "./fsutil.ts";
import { deployPreview, previewConfig } from "./preview-deploy.ts";
import type { Stage } from "./types.ts";

export const publisher = `
const {execFileSync} = require('node:child_process');
const {readFileSync} = require('node:fs');
const [repository, branch, mode, commit] = process.argv.slice(1);
let phase = 'credential binding';
try {
  if (readFileSync('/work/credentials/repository', 'utf8').trim() !== repository) throw new Error();
  const token = readFileSync('/work/credentials/token', 'utf8').trim();
  if (!token) throw new Error();
  const config = {GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null', GIT_TERMINAL_PROMPT:'0'};
  function git(args, env = {}) {
    return execFileSync('git', args, {cwd:'/tmp', env:{...process.env, ...config, ...env}, stdio:'pipe', encoding:'utf8'});
  }
  const authenticated = {
      GIT_CONFIG_COUNT:'1', GIT_CONFIG_KEY_0:'http.extraHeader',
      GIT_CONFIG_VALUE_0:'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64')
  };
  phase = 'git';
  git(['-c','http.followRedirects=false','ls-remote','--',repository], authenticated);
  if (mode === 'probe') {
    console.log('Target ls-remote succeeded.');
  } else if (mode === 'checkpoint') {
    const ref = 'refs/heads/' + branch;
    const expected = commit + '\\t' + ref;
    const remote = () => {
      try {
        return git(['-c','http.followRedirects=false','ls-remote','--exit-code','--refs','--',repository,ref], authenticated).trim();
      } catch (error) {
        if (error.status === 2) return null;
        throw error;
      }
    };
    const prior = remote();
    if (prior !== null && prior !== expected) throw new Error();
    if (prior === null) {
      git(['clone','--quiet','--bare','--','/work/input/build.bundle','publish.git']);
      if (git(['--git-dir=/tmp/publish.git','rev-parse','--verify','HEAD']).trim() !== commit) throw new Error();
      git(['--git-dir=/tmp/publish.git','-c','http.followRedirects=false','push','--no-follow-tags','--quiet',
        '--',repository,commit + ':' + ref], authenticated);
    }
    if (remote() !== expected) throw new Error();
  } else {
    git(['clone', '--quiet', '--bare', '--', '/work/input/build.bundle', 'publish.git']);
    git(['--git-dir=/tmp/publish.git', '-c', 'http.followRedirects=false', 'push', '--quiet',
      '--', repository, 'refs/heads/publish:refs/heads/' + branch], authenticated);
  }
} catch (error) {
  const stderr = String(error?.stderr ?? '');
  const reasons = [[/401|403|authentication failed|access denied/i, 'repository authorization denied'],
    [/404|repository not found/i, 'repository not found or not authorized'],
    [/could not resolve/i, 'repository hostname did not resolve'],
    [/certificate/i, 'repository TLS verification failed'],
    [/failed to connect|timed out|proxy|network is unreachable/i, 'repository connection failed'],
    [/SSL|TLS|schannel/i, 'repository TLS transport failed'],
    [/could not read Username|terminal prompts disabled/i, 'repository requested unsupported authentication'],
    [/usage: git|unknown option/i, 'invalid Git invocation']];
  const reason = reasons.find(([pattern]) => pattern.test(stderr))?.[1];
  const status = Number.isInteger(error?.status) ? ' exit ' + error.status : '';
  console.error('Target publication failed: ' + (reason ?? phase + status) + '.');
  process.exitCode=1;
}
`;

/** Returns remote Target. */
export function remoteTarget(repo: string) {
  return /^https:\/\//i.test(repo);
}

function checkedBranch(repository: string, runId: string, parityPending = false) {
  const url = URL.parse(repository);
  if (url?.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(url.pathname) ||
      !/^[a-z0-9][a-z0-9-]{0,95}$/.test(runId))
    throw new Error("Invalid target repository or publication run ID.");
  return `refs/heads/tf4/${runId}${parityPending ? "-parity-pending" : ""}`;
}

/** Publish Job. */
export function publishJob(repository: string, runId: string, probe = false, parityPending = false, env = process.env) {
  const branch = checkedBranch(repository, runId, parityPending).slice("refs/heads/".length);
  return targetJob(repository, runId, branch, probe, undefined, env);
}

function targetJob(repository: string, runId: string, branch: string, probe: boolean, checkpoint?: { commit: string; directory: string }, env = process.env) {
  const aks = env.TF4_PUBLICATION_MODE === "aks" || (checkpoint && env.TF4_AGENT_WORKSPACE === "ephemeral");
  const image = aks ? env.TF4_CANDIDATE_PUBLISH_IMAGE : "tf4/agent-codex:0.1.0";
  const claim = env.TF4_CANDIDATE_PUBLISH_PVC;
  const namespace = aks ? env.TF4_AGENT_NAMESPACE ?? "" : "tf4";
  if (aks && (!image || !/^[a-z0-9]+\.azurecr\.io\/transforge4\/[a-z0-9-]+@sha256:[a-f0-9]{64}$/.test(image) ||
      !claim || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(claim) || !namespace || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(namespace)))
    throw new Error("AKS publication requires a pinned TF4 image, an approved runs PVC, and a deployment namespace.");
  if (!aks && env.TF4_AGENT_WORKSPACE === "ephemeral")
    throw new Error("Ephemeral publication requires the AKS publication mode.");
  const bundle = checkpoint ? `${runId}/publish/${checkpoint.directory}` : `${runId}/publish`;
  const identity = checkpoint ? `${branch}:${checkpoint.directory}` : runId;
  const uid = aks ? 1000 : 10001;
  return { apiVersion: "batch/v1", kind: "Job",
    metadata: { name: `tf4-publish-${createHash("sha256").update(identity).digest("hex").slice(0, 24)}`,
      namespace },
    spec: { activeDeadlineSeconds: 120, ttlSecondsAfterFinished: 600, backoffLimit: 0,
      template: { ...(aks && { metadata: { labels: { "tf4.transforge.io/publisher": "true" } } }),
        spec: { restartPolicy: "Never", automountServiceAccountToken: false,
        securityContext: { runAsNonRoot: true, runAsUser: uid, runAsGroup: uid, seccompProfile: { type: "RuntimeDefault" } },
        ...(aks && { imagePullSecrets: [{ name: "tf4-image-pull" }],
          nodeSelector: { "kubernetes.azure.com/agentpool": "agents" },
          tolerations: [{ key: "workload", operator: "Equal", value: "tf4-agents", effect: "NoSchedule" }] }),
        containers: [{ name: "publisher", image, imagePullPolicy: aks ? "IfNotPresent" : "Never",
          command: ["node", "-e", publisher, repository, branch, ...(checkpoint ? ["checkpoint", checkpoint.commit] : probe ? ["probe"] : [])],
          env: [{ name: "HOME", value: "/tmp" }],
          resources: { requests: { cpu: "50m", memory: "64Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
          securityContext: { readOnlyRootFilesystem: true, allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } },
          volumeMounts: [...(probe ? [] : [{ name: "bundle", mountPath: "/work/input", readOnly: true, ...(aks && { subPath: bundle }) }]),
            { name: "credentials", mountPath: "/work/credentials", readOnly: true }, { name: "scratch", mountPath: "/tmp" }] }],
        volumes: [...(probe ? [] : [{ name: "bundle", ...(aks ? { persistentVolumeClaim: { claimName: claim, readOnly: true } } :
          { hostPath: { path: `/tf4-runs/${bundle}`, type: "Directory" } }) }]),
          { name: "credentials", secret: { secretName: "tf4-git" } }, { name: "scratch", emptyDir: { sizeLimit: "512Mi" } }],
      } },
    },
  };
}

/** Push a frozen checkpoint and record the exact verified remote ref. */
export async function retainCandidate(runDir: string, repository: string, runId: string, step: string, commit: string, apply = kubectl) {
  const base = checkedBranch(repository, runId);
  if (!/^(?:wave-[1-9]\d{0,7}-)?verify-\d{1,8}(?:-replay-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?$/.test(step) || !/^[a-f0-9]{40}$/.test(commit) ||
      path.basename(runDir) !== runId) throw new Error("Invalid frozen candidate checkpoint.");
  const receiptFile = path.join(runDir, "inventory", "candidate-checkpoints", `${step}.json`);
  const mode = process.env.TF4_CANDIDATE_RETENTION ?? "remote";
  if (mode === "bundle") {
    const receipt = await retainCandidateBundle(runDir, step, commit);
    await writeJson(receiptFile, receipt);
    return receipt;
  }
  if (mode !== "remote") throw new Error("Unsupported candidate retention mode.");
  if (!process.env.TF4_CONSOLE_TARGET_REPOS?.split(",").some(repo => repo.trim() === repository))
    throw new Error("The remote target is not allowlisted for checkpoint publication.");
  const ref = `${base}-candidates/${step}`;
  const directory = `checkpoint-${randomUUID()}`;
  const job = targetJob(repository, runId, ref.slice("refs/heads/".length), false, { commit, directory });
  const staging = path.join(runDir, "publish", directory);
  const workspace = path.join(runDir, "target");
  try {
    if (git(workspace, ["rev-parse", "--verify", "HEAD"]) !== commit) throw new Error();
    await mkdir(staging, { recursive: true, mode: 0o755 });
    const bundle = path.join(staging, "build.bundle");
    await gitAsync(workspace, ["bundle", "create", bundle, "HEAD"]);
    await chmod(bundle, 0o444);
    await apply(["create", "-f", "-"], JSON.stringify(job));
    await apply(["-n", job.metadata.namespace, "wait", `job/${job.metadata.name}`, "--for=condition=Complete", "--timeout=135s"]);
    const receipt = { sha: commit, ref };
    await writeJson(receiptFile, receipt);
    return receipt;
  } catch {
    throw new Error("Frozen candidate publication could not be verified.");
  } finally { await rm(staging, { recursive: true, force: true }); }
}

/** Publish only the commit that cleared full live verification. */
export async function publishLiveCandidate(stage: Pick<Stage, "run">, runDir: string, repository: string, runId: string,
  verdict: { allowPublication?: boolean; candidateSha?: string; failures: readonly string[] }, publish = publishTarget,
  preview?: { project: string; deploy?: typeof deployPreview }) {
  const commit = verdict.candidateSha;
  if (verdict.allowPublication !== true || verdict.failures.length || !commit) return false;
  return stage.run("publish:live", async () => {
    const target = path.join(runDir, "target");
    if (!/^[a-f0-9]{40}$/.test(commit) || git(target, ["rev-parse", "--verify", "HEAD"]) !== commit || changedPaths(target).length)
      throw new Error("Live publication requires the exact clean verified candidate.");
    await publish(runDir, repository, runId, commit);
    return true;
  }).then(async published => {
    const config = previewConfig();
    if (published && preview && config) await stage.run("preview:live", async () => {
      await (preview.deploy ?? deployPreview)(runDir, preview.project, commit, config);
      return true;
    });
    return published;
  });
}

/** Publish Target. */
export async function publishTarget(runDir: string, repository: string, runId: string, commit: string, parityPending = false) {
  const branch = checkedBranch(repository, runId, parityPending);
  const allowed = process.env.TF4_CONSOLE_TARGET_REPOS?.split(",").map(repo => repo.trim());
  if (!allowed?.includes(repository)) throw new Error("The remote target is not allowlisted for publication.");
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Invalid validated commit.");
  const mode = process.env.TF4_PUBLICATION_MODE ?? "job";
  if (mode !== "job" && mode !== "host" && mode !== "aks") throw new Error("Unsupported target publication mode.");
  if (mode !== "aks" && process.env.TF4_AGENT_WORKSPACE === "ephemeral") throw new Error("Ephemeral publication requires the AKS publication mode.");
  if (mode === "host") {
    const directory = await mkdtemp(path.join(tmpdir(), "tf4-publish-"));
    const exec = promisify(execFile);
    const invoke = (cwd: string, args: string[]) => exec("git", ["-c", "core.hooksPath=/dev/null",
      "-c", "http.followRedirects=false", ...args], { cwd, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    try {
      const bundle = path.join(directory, "candidate.bundle");
      const workspace = path.join(runDir, "target");
      const { stdout } = await invoke(workspace, ["rev-parse", "--verify", "HEAD"]);
      if (stdout.trim() !== commit) throw new Error("Candidate HEAD differs from the validated commit.");
      await invoke(workspace, ["bundle", "create", bundle, "HEAD"]);
      await invoke(directory, ["init", "--bare", "--template="]);
      const { stdout: refs } = await invoke(directory, ["bundle", "list-heads", bundle, "HEAD"]);
      if (refs.trim() !== `${commit} HEAD`) throw new Error("Candidate bundle does not contain the validated commit.");
      await invoke(directory, ["fetch", "--no-tags", "--", bundle, "HEAD"]);
      await invoke(directory, ["ls-remote", "--", repository]);
      await invoke(directory, ["push", "--no-follow-tags", "--", repository, `${commit}:${branch}`]);
    } catch {
      throw new Error("Host target publication failed.");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    return;
  }
  const job = publishJob(repository, runId, false, parityPending);
  const bundleRoot = path.join(runDir, "publish");
  await mkdir(bundleRoot, { recursive: true });
  const workspace = path.join(runDir, "target");
  const ref = "refs/heads/publish";
  git(workspace, ["update-ref", ref, commit]);
  const bundle = path.join(bundleRoot, "build.bundle");
  git(workspace, ["bundle", "create", bundle, ref]);
  await chmod(bundle, 0o444);
  await kubectl([mode === "aks" ? "create" : "apply", "-f", "-"], JSON.stringify(job));
  try {
    await kubectl(["-n", job.metadata.namespace, "wait", `job/${job.metadata.name}`, "--for=condition=Complete", "--timeout=135s"]);
  } catch {
    const reason = await kubectl(["-n", job.metadata.namespace, "get", `job/${job.metadata.name}`, "-o",
      'jsonpath={.status.conditions[?(@.type=="Failed")].reason}']).catch(() => "");
    throw new Error(reason.trim() === "DeadlineExceeded" ?
      "Target publication Job exceeded its deadline; check publisher egress to the target repository host." :
      "Target publication Job did not complete.");
  }
}
