// Scans XML configuration and project files into flat element lists with line numbers.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

/** Describes one XML element; `parent` is the index of the enclosing element or -1. */
export type XmlElement = { name: string; attrs: Record<string, string>; line: number; parent: number; text: string };

const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[?!][^>]*>|<(\/?)([\w:.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
const attributes = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const maxElements = 50_000;

/** Lists XML elements in document order with decoded attributes and trimmed leading text. */
export function xmlElements(text: string): XmlElement[] {
  const elements: XmlElement[] = [];
  const open: number[] = [];
  let line = 1, last = 0;
  for (const match of text.matchAll(tags)) {
    line += text.slice(last, match.index).split("\n").length - 1;
    last = match.index;
    if (match[2] === undefined) continue;
    if (match[1]) {
      for (let i = open.length - 1; i >= 0; i--) if (elements[open[i]!]!.name === match[2]) { open.length = i; break; }
      continue;
    }
    if (elements.length >= maxElements) break;
    const attrs: Record<string, string> = {};
    for (const attribute of match[3]!.matchAll(attributes)) attrs[attribute[1]!] = attribute[2] ?? attribute[3] ?? "";
    const selfClosing = /\/\s*$/.test(match[3]!);
    const following = text.slice(match.index + match[0].length, match.index + match[0].length + 400);
    const own = elements.push({ name: match[2], attrs, line, parent: open.at(-1) ?? -1,
      text: selfClosing ? "" : /^[^<]*/.exec(following)![0].trim() }) - 1;
    if (!selfClosing) open.push(own);
  }
  return elements;
}
