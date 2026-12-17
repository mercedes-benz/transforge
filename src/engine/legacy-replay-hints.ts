// Implements legacy replay hints.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { screenPath } from "../project/parity-schema.ts";

/** Returns jsp Candidates. */
export function jspCandidates(text: string) {
  const body = text.replace(/<%--[\s\S]*?--%>|<!--[\s\S]*?-->/g, match => match.replace(/[^\r\n]/g, " "));
  const anchors = new Set<string>();
  const links = [];
  for (const tag of body.matchAll(/<([\w:-]+)\b((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attrs = new Map([...tag[2]!.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
      .map(match => [match[1]!.toLowerCase(), match[2] ?? match[3] ?? ""]));
    const id = attrs.get("id") ?? "";
    if (/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(id)) anchors.add("#" + id);
    const name = tag[1]!.toLowerCase();
    const href = name === "a" || name === "html:link" ? attrs.get("href") ?? attrs.get("page") : undefined;
    const route = href?.replaceAll("&amp;", "&").split("#")[0] ?? "";
    const path = route.split("?")[0]!;
    if (path.endsWith(".do") && screenPath.safeParse(route).success)
      links.push({ path, request: route, line: body.slice(0, tag.index).split("\n").length });
  }
  return { anchors: [...anchors].sort(), links };
}
