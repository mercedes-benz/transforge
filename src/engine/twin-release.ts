// Rolls out and verifies an exact staged artifact on an isolated Deployment.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { isDeepStrictEqual } from "node:util";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { kubectl } from "../agents/crossplane.ts";
import { verifiedJarCommand } from "./twin-artifact.ts";

const label = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const image = z.string().regex(/^[a-z0-9][a-z0-9./:_-]+@sha256:[a-f0-9]{64}$/);
const template = z.looseObject({
  metadata: z.looseObject({ annotations: z.record(z.string(), z.string()).optional() }).default({}),
  spec: z.looseObject({
    serviceAccountName: label, automountServiceAccountToken: z.literal(false),
    containers: z.array(z.looseObject({
      name: z.string(), image: z.string(), command: z.array(z.string()).optional(), args: z.array(z.string()).optional(),
      readinessProbe: z.looseObject({ httpGet: z.looseObject({ path: z.string() }) }).optional(),
      env: z.array(z.looseObject({ name: z.string() })).optional(),
      volumeMounts: z.array(z.looseObject({ name: z.string(), mountPath: z.string() })).optional(),
    })).length(1),
    volumes: z.array(z.looseObject({ name: z.string(),
      persistentVolumeClaim: z.looseObject({ claimName: z.string(), readOnly: z.boolean().optional() }).optional(),
    })),
  }),
});
const deployment = z.object({
  metadata: z.object({ resourceVersion: z.string(), generation: z.number().int(), annotations: z.record(z.string(), z.string()).optional() }),
  spec: z.object({ replicas: z.literal(1), template }),
  status: z.object({ observedGeneration: z.number().optional(), updatedReplicas: z.number().optional(), availableReplicas: z.number().optional(),
    readyReplicas: z.number().optional(), replicas: z.number().optional() }).optional(),
});
const settings = z.object({ namespace: label, deployment: label, claim: label, workload: label, runtimeImage: image,
  health: z.string().url().refine(text => {
    const url = new URL(text);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash &&
      /^\/[a-zA-Z0-9/_-]+$/.test(url.pathname);
  }),
});
const release = z.object({ commit: z.string().regex(/^[a-f0-9]{40}$/), digest, subPath: z.string().regex(/^[a-z0-9-]+\/release-[a-f0-9]{64}$/) });
const annotation = "tf4.transforge.io/artifact-sha256";
const commitAnnotation = "tf4.transforge.io/candidate-commit";
type Control = (args: string[], input?: string) => Promise<string>;
type Deployment = z.infer<typeof deployment>;
const ready = (state: Deployment) => {
  const s = state.status;
  return s?.observedGeneration === state.metadata.generation &&
    s.replicas === 1 && s.updatedReplicas === 1 && s.readyReplicas === 1 && s.availableReplicas === 1;
};

/** Replace only the release Pod template, retaining and verifying the previous revision on failure. */
export async function rollOutTwinRelease(input: z.input<typeof settings>, candidate: z.input<typeof release>,
  control: Control = kubectl, health = (url: string) => fetch(url, { redirect: "error", signal: AbortSignal.timeout(1500) }).then(r => r.ok, () => false),
  pause = (ms: number) => setTimeout(ms), attempts = 90) {
  const config = settings.parse(input);
  const next = release.parse(candidate);
  if (!next.subPath.endsWith(`/release-${next.digest}`)) throw new Error("Release path must be content-addressed.");
  const command = (args: string[], data?: unknown) => control(["-n", config.namespace, ...args, "--request-timeout=10s"],
    data === undefined ? undefined : JSON.stringify(data));
  const read = async () => deployment.parse(JSON.parse(await command(["get", "deployment", config.deployment, "-o", "json"])));
  const prior = await read();
  if (!ready(prior) || !await health(config.health)) throw new Error("Isolated release has no healthy rollback revision.");
  const original = prior.spec.template;
  const desired = structuredClone(original);
  const container = desired.spec.containers[0]!;
  const volume = desired.spec.volumes.find(item => item.name === "artifact");
  const mount = container.volumeMounts?.find(item => item.name === "artifact");
  if (desired.spec.serviceAccountName !== config.workload ||
      !volume || volume.persistentVolumeClaim?.claimName !== config.claim || !volume.persistentVolumeClaim.readOnly ||
      !mount || mount.mountPath !== "/workspace" || mount.readOnly !== true || mount.subPathExpr ||
      container.readinessProbe?.httpGet.path !== new URL(config.health).pathname)
    throw new Error("Isolated Deployment does not satisfy the release contract.");
  mount.subPath = next.subPath;
  container.image = config.runtimeImage;
  container.command = verifiedJarCommand;
  delete container.args;
  container.env = [...(container.env ?? []).filter(env => env.name !== "TF4_ARTIFACT_DIGEST"), { name: "TF4_ARTIFACT_DIGEST", value: next.digest }];
  desired.metadata.annotations = { ...desired.metadata.annotations, [annotation]: next.digest, [commitAnnotation]: next.commit };
  const patch = (state: Deployment, value: typeof original) => command(["patch", "deployment", config.deployment, "--type=json", "--patch-file=/dev/stdin"], [
    { op: "test", path: "/metadata/resourceVersion", value: state.metadata.resourceVersion },
    { op: "replace", path: "/spec/template", value },
  ]);
  const matches = (state: Deployment, expected: typeof desired) => {
    const wanted = expected.spec.containers[0]!, actual = state.spec.template.spec.containers[0]!;
    return isDeepStrictEqual(state.spec.template.metadata.annotations, expected.metadata.annotations) &&
      actual.image === wanted.image && isDeepStrictEqual(actual.command, wanted.command) &&
      isDeepStrictEqual(actual.env, wanted.env) && isDeepStrictEqual(actual.volumeMounts, wanted.volumeMounts);
  };
  const wait = async (expected: typeof desired) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const state = await read();
      if (!matches(state, expected)) throw new Error("Isolated release template changed during rollout.");
      if (ready(state) && await health(config.health)) return state.metadata.annotations?.["deployment.kubernetes.io/revision"];
      if (attempt + 1 < attempts) await pause(2000);
    }
    throw new Error("Isolated release did not become healthy.");
  };
  try {
    await patch(prior, desired);
    return { revision: await wait(desired), digest: next.digest };
  } catch (error) {
    try {
      const current = await read();
      if (matches(current, desired)) {
        await patch(current, original);
        await wait(original);
      } else if (!matches(current, original) || !ready(current) || !await health(config.health)) {
        throw new Error("Isolated release no longer matches a known revision.", { cause: error });
      }
    } catch (cause) { throw new Error("Isolated promotion failed and the previous revision was not verified healthy.", { cause }); }
    throw error;
  }
}
