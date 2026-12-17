// Derives replay hints (fragment dependencies and static anchors) from Thymeleaf templates.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { templateName } from "../../modules/legacy-inventory/thymeleaf.ts";

export const isThymeleafTemplate = (file: string) => templateName(file) !== undefined;

/** Returns the template files a Thymeleaf template includes and the element ids it declares. */
export function thymeleafHints(file: string, content: string) {
  const markup = content.replace(/<!--[\s\S]*?-->/g, "");
  const root = file.slice(0, file.lastIndexOf("templates/") + "templates/".length);
  const dependencies = [...markup.matchAll(/\bth:(?:replace|insert|include)\s*=\s*"\s*(?:~\{\s*)?([\w./-]+)\s*::/g)].map(match => `${root}${match[1]}.html`);
  const anchors = [...markup.matchAll(/<[a-z][^<>]*?\s+id\s*=\s*(['"])([A-Za-z][A-Za-z0-9_-]{0,79})\1/gi)].map(match => "#" + match[2]);
  return { dependencies, anchors };
}
