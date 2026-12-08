// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { renderPrompt, type ReceiptAsset } from "../agents/assets.ts";

/** Append the compile-only checklist if the receipt includes it. */
export async function appendCompileChecklist(prompt: string, assets?: ReceiptAsset[]) {
  const name = "compile-only-checklist-v2";
  if (assets && !assets.some(item => item.path === `prompts/${name}.hbs`)) return prompt;
  return prompt + "\n\n" + await renderPrompt(name, {}, assets);
}
