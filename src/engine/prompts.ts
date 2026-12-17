// Implements prompts.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Playbook } from "../playbook/schema.ts";
import { describeTargetStack } from "../playbook/target-stack.ts";
import { promptReference, renderPrompt, skillText, type ReceiptAsset } from "../agents/assets.ts";

/** Returns salvage Prompt. */
export async function salvagePrompt(category: Playbook["salvage"]["categories"][number], declared: string[], errors: string[],
  peerFiles: string[] = [], assets?: ReceiptAsset[], parityPaths?: string[]) {
  const frameAttribute = category.frameAttribute ?? "";
  return renderPrompt("salvage", { id: category.id, kind: category.kind, instructions: await promptReference(category.prompt, assets), output: category.output,
    declared, errors, shape: await renderPrompt(`schema-${category.kind}`, {
      frameAttribute, label: frameAttribute.charAt(0).toUpperCase() + frameAttribute.slice(1),
    }, assets), fidelity: await skillText("source-fidelity", assets),
    definitionPattern: category.definitionPattern, peers: peerFiles.join(", "), minLinkedRooms: category.minLinkedRooms,
    images: category.kind === "images", parityPaths }, assets);
}

/** Returns convert Prompt. */
export async function convertPrompt(slice: Playbook["convert"]["slices"][number], summaries: string[], failures: string[],
  advisory: string[] = [], rules: string[] = [], moduleLineLimit?: number, assets?: ReceiptAsset[], targetStack?: Playbook["targetStack"]) {
  const scope = await promptReference(slice.scope, assets);
  const stack = targetStack ? `\n\nTarget stack: ${describeTargetStack(targetStack)}.` : "";
  return renderPrompt("convert", { id: slice.id, scope: scope + stack, writeScopes: slice.writeScopes.join(", "),
    moduleLineLimit, summaries: summaries.length ? summaries.join("\n") : "(none)", failures, advisory,
    rules: rules.join("\n"), scenarios: slice.scenarios.join(", ") }, assets);
}

/** Short, body-free summary of one salvaged output for prompts and the owner gate. */
export function summarizeSalvage(id: string, output: unknown): string {
  const data = output as Record<string, unknown>;
  if ("skipped" in data) return `- ${id}: skipped (${String(data.reason)})`;
  const keys = (value: unknown) => (Array.isArray(value) ? value.slice(0, 12).map(({ id, ref }) => String(id ?? ref)) : Object.keys((value ?? {}) as object).slice(0, 12));
  const list = data.frames ?? data.sequences ?? data.nodes ?? data.events ?? data.pieces ?? data.rules;
  const total = Array.isArray(list) ? list.length : Object.keys((list ?? {}) as object).length;
  return `- ${id} (${String(data.kind)}): ${total} entries, e.g. ${keys(list).join(", ")}; file salvaged/${id}.json`;
}
