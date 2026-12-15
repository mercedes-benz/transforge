// Mounts the playbook's reviewed web manifests into generation and repair turn inputs.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ReceiptAsset } from "../agents/assets.ts";
import { legacyPromptFragment } from "./legacy-prompt-fragments.ts";

const manifest = /^playbooks\/assets\/npm\/[a-z0-9][\w.-]*\/(package\.json|package-lock\.json)$/;
const webFile = /^web\/(?:package(?:-lock)?\.json|tsconfig[\w.-]*\.json|vite\.config\.[cm]?[jt]s)$/;

/** Mounts the reviewed manifests under `contract/npm-template/` and returns the prompt addition, or nothing when the playbook has none. */
export async function webTemplateInstructions(input: string, assets: ReceiptAsset[] | undefined, applies = true) {
  const files = applies ? (assets ?? []).filter(item => manifest.test(item.path)) : [];
  if (files.length !== 2) return "";
  await mkdir(path.join(input, "contract", "npm-template"), { recursive: true });
  for (const file of files) await writeFile(path.join(input, "contract", "npm-template", path.basename(file.path)), file.contents);
  return "\n" + await legacyPromptFragment("legacy-web-template-v2", assets);
}

/** Returns true when any diagnostic concerns the web package or build configuration files. */
export const touchesWebPackage = (rows: readonly { file: string }[]) => rows.some(row => webFile.test(row.file));
