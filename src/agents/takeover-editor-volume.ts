// Seeds and reads the isolated editor claim through bounded transfer Pods.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { kubectl, kubectlContext } from "./crossplane.ts";
import { takeoverEditorResources } from "./takeover-editor.ts";
import { archiveWorkspace, restoreWorkspaceArchive, sealWorkspaceArchive } from "./workspace-transfer.ts";

const run = promisify(execFile);
const byteLimit = 64 * 1024 * 1024;
const claim = "workspace";
type Options = Omit<Parameters<typeof takeoverEditorResources>[0], "workspaceClaim">;
type Resource = { apiVersion: string; kind: string; metadata: { name: string; namespace?: string }; spec?: object };
const spec = (options: Options) => takeoverEditorResources({ ...options, workspaceClaim: claim });
const create = (resource: Resource) => kubectl(["create", "-f", "-", "-o", "json"], JSON.stringify(resource));
const identity = z.object({ metadata: z.object({ uid: z.uuid() }) });

async function inScratch<T>(work: (scratch: string) => Promise<T>) {
  const scratch = await mkdtemp(path.join(tmpdir(), "tf4-editor-"));
  try { return await work(scratch); }
  finally { await rm(scratch, { recursive: true, force: true }); }
}

export async function editorArchiveDirectory(root: string, requestId: string) {
  const directory = path.join(root, "takeover", z.uuid().parse(requestId));
  if (await realpath(directory) !== directory) throw new Error("Invalid editor archive directory.");
  return directory;
}

async function transfer(options: Options, readOnly: boolean, input?: Buffer) {
  const { pod } = spec(options);
  const name = readOnly ? "workspace-export" : "workspace-seed";
  const namespace = pod.metadata.namespace;
  const mount = { name: "workspace", mountPath: "/workspace", readOnly };
  const container = { ...pod.spec.containers[0], name: "transfer",
    command: ["/bin/sleep", "120"], args: [], ports: [], env: [], volumeMounts: [mount] };
  const command = readOnly ? ["tar", "-cf", "-", "--exclude=.git", "--exclude=node_modules", "-C", "/workspace", "."]
    : ["tar", "-xof", "-", "--no-same-permissions", "-C", "/workspace"];
  await create({ apiVersion: "v1", kind: "Pod", metadata: { name, namespace },
    spec: { ...pod.spec, activeDeadlineSeconds: 120, containers: [container], volumes: [pod.spec.volumes[0]] } });
  try {
    await kubectl(["-n", namespace, "wait", "--for=condition=Ready", `pod/${name}`, "--timeout=90s"]);
    const exec = run("kubectl", [...kubectlContext(), "-n", namespace, "exec", ...(input ? ["-i"] : []),
      name, "--", ...command], { encoding: "buffer", maxBuffer: byteLimit, timeout: 90_000 });
    if (input) {
      exec.child.stdin?.on("error", () => {});
      exec.child.stdin?.end(input);
    }
    return (await exec).stdout;
  } finally {
    await kubectl(["-n", namespace, "delete", "pod", name, "--wait=true", "--timeout=30s"]);
  }
}

export async function seedEditorVolume(options: Options, directory: string, captureSha: string) {
  const { network, pod } = spec(options);
  const namespace = pod.metadata.namespace;
  const source = path.join(directory, `${z.hash("sha256").parse(captureSha)}.tar`);
  return inScratch(async scratch => {
    const tree = path.join(scratch, "tree"), archive = path.join(scratch, "workspace.tar");
    await mkdir(tree);
    const capture = await open(source, "r");
    try { if ((await capture.stat()).size > byteLimit) throw new Error("Editor capture exceeds the transfer limit."); }
    finally { await capture.close(); }
    await restoreWorkspaceArchive(tree, source, captureSha);
    await archiveWorkspace(tree, archive);
    const file = await open(archive, "r");
    try {
      if ((await file.stat()).size > byteLimit) throw new Error("Editor archive exceeds the transfer limit.");
      const data = await file.readFile();
      await create({ apiVersion: "v1", kind: "Namespace", metadata: { name: namespace } });
      await create({ apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name: "default-deny", namespace },
        spec: { podSelector: {}, policyTypes: ["Ingress", "Egress"] } });
      await create(network);
      await create({ apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: { name: claim, namespace },
        spec: { accessModes: ["ReadWriteOnce"], resources: { requests: { storage: "1Gi" } } } });
      await transfer(options, false, data);
    } finally { await file.close(); }
    return identity.parse(JSON.parse(await create(pod))).metadata.uid;
  });
}

export function exportEditorVolume(options: Options, directory: string) {
  return sealWorkspaceArchive(directory, async archive => writeFile(archive, await transfer(options, true), { mode: 0o600 }));
}
