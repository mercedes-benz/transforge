// Implements publish target.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { kubectl } from "../agents/crossplane.ts";
import { git } from "./fsutil.ts";

const publisher = `
const {execFileSync} = require('node:child_process');
const {readFileSync} = require('node:fs');
const [repository, branch, mode] = process.argv.slice(1);
let phase = 'credential binding';
try {
  if (readFileSync('/work/credentials/repository', 'utf8').trim() !== repository) throw new Error();
  const token = readFileSync('/work/credentials/token', 'utf8').trim();
  if (!token) throw new Error();
  const config = {GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null', GIT_TERMINAL_PROMPT:'0'};
  function git(args, env = {}) {
    execFileSync('git', args, {cwd:'/tmp', env:{...process.env, ...config, ...env}, stdio:'pipe'});
  }
  const authenticated = {
      GIT_CONFIG_COUNT:'1', GIT_CONFIG_KEY_0:'http.extraHeader',
      GIT_CONFIG_VALUE_0:'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64')
  };
  phase = 'git';
  git(['-c','http.followRedirects=false','ls-remote','--',repository], authenticated);
  if (mode === 'probe') {
    console.log('Target ls-remote succeeded.');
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
export function publishJob(repository: string, runId: string, probe = false, parityPending = false) {
  const branch = checkedBranch(repository, runId, parityPending).slice("refs/heads/".length);
  return { apiVersion: "batch/v1", kind: "Job",
    metadata: { name: `tf4-publish-${createHash("sha256").update(runId).digest("hex").slice(0, 24)}`, namespace: "tf4" },
    spec: { activeDeadlineSeconds: 120, ttlSecondsAfterFinished: 600, backoffLimit: 0,
      template: { spec: { restartPolicy: "Never", automountServiceAccountToken: false,
        securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, seccompProfile: { type: "RuntimeDefault" } },
        containers: [{ name: "publisher", image: "tf4/agent-codex:0.1.0", imagePullPolicy: "Never",
          command: ["node", "-e", publisher, repository, branch, ...(probe ? ["probe"] : [])],
          env: [{ name: "HOME", value: "/tmp" }],
          resources: { requests: { cpu: "50m", memory: "64Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
          securityContext: { readOnlyRootFilesystem: true, allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } },
          volumeMounts: [...(probe ? [] : [{ name: "bundle", mountPath: "/work/input", readOnly: true }]),
            { name: "credentials", mountPath: "/work/credentials", readOnly: true }, { name: "scratch", mountPath: "/tmp" }] }],
        volumes: [...(probe ? [] : [{ name: "bundle", hostPath: { path: `/tf4-runs/${runId}/publish`, type: "Directory" } }]),
          { name: "credentials", secret: { secretName: "tf4-git" } }, { name: "scratch", emptyDir: { sizeLimit: "512Mi" } }],
      } },
    },
  };
}

/** Publish Target. */
export async function publishTarget(runDir: string, repository: string, runId: string, commit: string, parityPending = false) {
  const branch = checkedBranch(repository, runId, parityPending);
  const allowed = process.env.TF4_CONSOLE_TARGET_REPOS?.split(",").map(repo => repo.trim());
  if (!allowed?.includes(repository)) throw new Error("The remote target is not allowlisted for publication.");
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Invalid validated commit.");
  const mode = process.env.TF4_PUBLICATION_MODE ?? "job";
  if (mode !== "job" && mode !== "host") throw new Error("Unsupported target publication mode.");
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
  await kubectl(["apply", "-f", "-"], JSON.stringify(job));
  try {
    await kubectl(["-n", "tf4", "wait", `job/${job.metadata.name}`, "--for=condition=Complete", "--timeout=135s"]);
  } catch { throw new Error("Target publication Job did not complete."); }
}
