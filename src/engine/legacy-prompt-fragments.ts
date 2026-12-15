// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { renderPrompt, type ReceiptAsset } from "../agents/assets.ts";

const legacy = {
  "legacy-npm-catalog": "Before changing npm dependencies, consult /work/input/contract/npm-catalog.txt and use only listed versions.",
  "legacy-maven-plan": "Keep existing Maven dependencies when possible. Before adding or changing any Maven coordinate or version, consult /work/input/contract/maven-catalog.txt and use only listed entries. Read only relevant lines.",
  "legacy-maven-repair": "Before changing Maven coordinates, consult only relevant lines of /work/input/contract/maven-catalog.txt.",
  "legacy-nuget-plan": "Keep existing NuGet packages when possible. Before adding or changing any PackageReference id or version, consult /work/input/contract/nuget-catalog.txt and use only listed entries; keep backend/packages.lock.json in sync. Read only relevant lines.",
  "legacy-nuget-repair": "Before changing NuGet package references, consult only relevant lines of /work/input/contract/nuget-catalog.txt and keep backend/packages.lock.json in sync.",
  "legacy-compile-repair": "Fix compilation without changing behavior. Address only these compiler diagnostics:",
  "legacy-verifier-repair": "Repair only these verifier diagnostics. Preserve the frozen requirements and unrelated behavior:",
  "legacy-revision-v2": "Follow /work/input/contract/nfr-revision.json for the revised rule and its playbook-owned interface.",
  "legacy-replay-expectations-v2": "Render each contracted screen at its reviewed target path with elements matching the selectors in /work/input/contract/replay-expectations.json: the read selector wrapping the screen's main content, the action anchor wrapping the displayed API data, and the messages selector for notices.",
  "legacy-layout-context-v2": "The legacy rendering of each contracted screen is in /work/input/contract/legacy-ui/<dir>/ (index.json there lists each screen's directory, target path and read selector). Use page.html for element structure, nesting, roles and CSS class names, and ship styles.css as a web asset referenced with a relative path, so the page renders the same visible element sequence (tag, parent tag and role, as listed in nodes.json) and the same layout at 1280x800. Render every data value (names, descriptions, counts, dates) from the API at runtime; never paste page.html markup or captured text into source, and never inject HTML strings. Legacy templates under /work/input/legacy show the source structure; nodes.json and screenshot.png are the parity reference.",
  "legacy-web-template-v2": "Start web/package.json and web/package-lock.json from the reviewed manifests in /work/input/contract/npm-template/ (same dependency versions; change only the package name and scripts). Build with `vite build` into web/dist with `base: \"./\"` in web/vite.config.ts and the @vitejs/plugin-react plugin, add the script \"build\": \"vite build\", and keep API calls relative with fetch(\"api/...\").",
  "legacy-slice-openapi-v2": "/work/input/contract/openapi.json is an OpenAPI 3.1 document that lists only the HTTP routes this slice owns or calls. Do not add or change other routes.",
  "legacy-generation-batching-v2": "Aim for at most seven requests. Batch related source writes; do not reread instructions or files already inspected.",
  "legacy-wave-repair-rules-v2": "Preserve the existing architecture and locked requirements.",
};

export function legacyPromptFragment(name: keyof typeof legacy, assets?: ReceiptAsset[], detail = "") {
  if (!assets || assets.some(item => item.path === `prompts/${name}.hbs`))
    return renderPrompt(name, { diagnostics: detail, family: detail }, assets);
  const suffix = name === "legacy-compile-repair" || name === "legacy-verifier-repair" ? "\n" + detail :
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
