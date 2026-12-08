// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { renderPrompt, type ReceiptAsset } from "../agents/assets.ts";

const legacy = {
  "legacy-npm-catalog": "Before changing npm dependencies, consult /work/input/contract/npm-catalog.txt and use only listed versions.",
  "legacy-maven-plan": "Keep existing Maven dependencies when possible. Before adding or changing any Maven coordinate or version, consult /work/input/contract/maven-catalog.txt and use only listed entries. Read only relevant lines.",
  "legacy-maven-repair": "Before changing Maven coordinates, consult only relevant lines of /work/input/contract/maven-catalog.txt.",
  "legacy-compile-repair": "Fix compilation without changing behavior. Address only these compiler diagnostics:",
  "legacy-revision-v2": "Follow /work/input/contract/nfr-revision.json for the revised rule and its playbook-owned interface.",
  "legacy-generation-batching-v2": "Aim for at most seven requests. Batch related source writes; do not reread instructions or files already inspected.",
  "legacy-wave-repair-rules-v2": "Preserve the existing architecture and locked requirements.",
};

export function legacyPromptFragment(name: keyof typeof legacy, assets?: ReceiptAsset[], detail = "") {
  if (!assets || assets.some(item => item.path === `prompts/${name}.hbs`))
    return renderPrompt(name, { diagnostics: detail, family: detail }, assets);
  const suffix = name === "legacy-compile-repair" ? "\n" + detail :
    name === "legacy-wave-repair-rules-v2" && detail ? ` Repair only the ${detail} diagnostics in this packet.` : "";
  return Promise.resolve(legacy[name] + suffix);
}

/** Render the scoped repair instructions without changing their receipt replay bytes. */
export function legacyRepairScope(assets: ReceiptAsset[] | undefined, selected: string[], extended: boolean, writable?: string[]) {
  const name = "legacy-repair-scope-v2";
  const files = JSON.stringify(selected);
  const limit = extended ? "twelve requests and twelve tool calls" : "eight requests and eight tool calls";
  const allowlist = writable ? JSON.stringify(writable) : "";
  if (!assets || assets.some(item => item.path === `prompts/${name}.hbs`))
    return renderPrompt(name, { files, limit, allowlist }, assets).then(prompt => "\n" + prompt);
  return Promise.resolve(`\nMounted candidate files: ${files}\nRepair only diagnostics for this scope. Do not reconstruct missing existing files. ` +
    `Read only relevant lines and batch the edits; use at most ${limit}.` +
    (allowlist ? `\nWrite allowlist (all other output is rejected): ${allowlist}. ` +
      "Only these files are in /work/workspace. Other mounted candidate files are read-only under /work/input/candidate." : ""));
}
