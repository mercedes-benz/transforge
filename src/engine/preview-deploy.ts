// Deploys the exact verified candidate image with its migrations and reviewed seed as a TransForge-owned preview.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { kubectl } from "../agents/crossplane.ts";
import { frozenBackend, migrationScripts } from "../checks/migration-sources.ts";
import { backendLayout } from "../playbook/target-stack.ts";
import { guardedSeedSql, runSeedSnapshot } from "../checks/seed-sql.ts";
import { writeJson } from "./fsutil.ts";
import { previewNames, renderPreviewResources } from "./preview-resources.ts";

const imageReceipt = z.object({ passed: z.literal(true), image: z.string().regex(/@sha256:[a-f0-9]{64}$/) });
type Kubectl = (args: string[], input?: string) => Promise<string>;

/** Reads the opt-in preview target; returns nothing unless TF4_PREVIEW_HOST is set. */
export function previewConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env.TF4_PREVIEW_HOST === undefined) return;
  if (!env.TF4_AGENT_NAMESPACE) throw new Error("Preview deployment requires TF4_AGENT_NAMESPACE.");
  if (!env.TF4_VERIFY_POSTGRES_IMAGE) throw new Error("Preview deployment requires TF4_VERIFY_POSTGRES_IMAGE.");
  return { host: env.TF4_PREVIEW_HOST, namespace: env.TF4_AGENT_NAMESPACE, postgresImage: env.TF4_VERIFY_POSTGRES_IMAGE };
}

/** Builds the ordered init scripts: committed Flyway migrations followed by the guarded reviewed seed. */
export async function previewScripts(runDir: string, commit: string) {
  const migrations = await migrationScripts(path.join(runDir, "target"), commit, backendLayout[await frozenBackend(runDir)].migrations);
  const scripts = migrations.map((migration, index) => ({ name: `${String(index + 1).padStart(4, "0")}-${migration.name}`, sql: migration.sql }));
  const snapshot = await runSeedSnapshot(runDir);
  const seed = snapshot ? guardedSeedSql(snapshot) : "";
  return seed ? [...scripts, { name: "9999-seed.sql", sql: seed }] : scripts;
}

/** Applies the preview resources for a published candidate and records a receipt once the rollout is ready. */
export async function deployPreview(runDir: string, project: string, commit: string, config: NonNullable<ReturnType<typeof previewConfig>>,
  kube: Kubectl = kubectl) {
  const built = imageReceipt.parse(JSON.parse(await readFile(path.join(runDir, "receipts", "image-build", `${commit}.json`), "utf8")));
  const backend = await frozenBackend(runDir);
  const resources = renderPreviewResources({ project, namespace: config.namespace, host: config.host, image: built.image,
    postgresImage: config.postgresImage, commit, scripts: await previewScripts(runDir, commit),
    ...(backend === "aspnet-core" && { backend }) });
  const { name, secret } = previewNames(project);
  const namespaceArgs = ["-n", config.namespace];
  try {
    await kube([...namespaceArgs, "create", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "Secret", type: "Opaque",
      metadata: { name: secret, labels: { "tf4.transforge.io/preview": project } },
      stringData: { username: "app", password: randomBytes(32).toString("hex") } }));
  } catch (error) {
    if (!/AlreadyExists/.test(String((error as { stderr?: unknown }).stderr ?? error)))
      throw new Error("The preview database Secret could not be created.", { cause: error });
  }
  await kube([...namespaceArgs, "apply", "--server-side", "--field-manager=tf4-preview", "-f", "-"],
    JSON.stringify({ apiVersion: "v1", kind: "List", items: resources }));
  await kube([...namespaceArgs, "rollout", "status", `deployment/${name}`, "--timeout=180s"]);
  const receipt = { url: `https://${config.host}/${project}/`, image: built.image, commit, appliedAt: new Date().toISOString() };
  await writeJson(path.join(runDir, "receipts", "preview", `${commit}.json`), receipt);
  return receipt;
}
