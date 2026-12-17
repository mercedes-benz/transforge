// Implements mount assets.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import type { ReceiptAsset } from "./assets.ts";

/** Defines assets Api. */
export const assetsApi = "tf4.transforge.io/v1alpha1";
/** Describes asset Projection. */
type ProjectionItem = { key: string; path: string };
export type AssetProjection = { name: string; items: ProjectionItem[]; skills: ProjectionItem[] };

/** Returns projected Assets. */
export function projectedAssets(runId: string, turnName: string, assets: ReceiptAsset[], prompt: string, isolated = false) {
  const name = `tf4-${isolated ? "twin-" : ""}assets-${createHash("sha256").update(runId).digest("hex").slice(0, 24)}`;
  const promptKey = `prompt-${turnName}`;
  const files = assets.filter(item => /^(?:agents\/[^/]+\.yaml|skills\/(?:[^/]+\.md|[a-z0-9-]+\/SKILL\.md))$/.test(item.path))
    .map(item => ({ key: item.path.replaceAll("/", "-").toLowerCase(), path: item.path.replace(/^agents\//, "agent/"), data: item.contents }));
  files.push({ key: promptKey, path: "prompts/prompt.md", data: prompt });
  const data = Object.fromEntries(files.map(item => [item.key, item.data]));
  const items = files.map(({ key, path }) => ({ key, path }));
  const skills = items.filter(item => /^skills\/[a-z0-9-]+\/SKILL\.md$/.test(item.path))
    .map(({ key, path }) => ({ key, path: path.slice("skills/".length) }));
  return { name, items, skills, data };
}

/** Publish Assets. */
export async function publishAssets(control: (args: string[], input?: string) => Promise<string>,
  runDir: string, turnName: string, namespace: string, assets: ReceiptAsset[], prompt: string, isolated = false): Promise<AssetProjection> {
  const { name, items, skills, data } = projectedAssets(path.basename(runDir), turnName, assets, prompt, isolated);
  const address = ["agentassets.tf4.transforge.io", name, "-n", namespace];
  if (!(await control(["get", ...address, "-o", "name", "--ignore-not-found"])).trim()) {
    try {
      await control(["create", "-f", "-"], JSON.stringify({
        apiVersion: assetsApi, kind: "AgentAssets", metadata: { name, namespace }, spec: { data },
      }));
      return { name, items, skills };
    } catch (error) {
      if (!(await control(["get", ...address, "-o", "name", "--ignore-not-found"])).trim()) throw error;
    }
  }
  await control(["patch", ...address, "--type=merge", "--patch-file=/dev/stdin"], JSON.stringify({ spec: { data } }));
  return { name, items, skills };
}

/** Returns remove Mounted Prompt. */
export async function removeMountedPrompt(control: (args: string[], input?: string) => Promise<string>,
  projection: AssetProjection, namespace: string) {
  const prompt = projection.items.find(item => item.path === "prompts/prompt.md");
  if (prompt) await control(["patch", "agentassets.tf4.transforge.io", projection.name, "-n", namespace,
    "--type=merge", "--patch-file=/dev/stdin"], JSON.stringify({ spec: { data: { [prompt.key]: null } } }));
}
