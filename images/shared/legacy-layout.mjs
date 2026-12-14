// Captures a sanitized snapshot of a page's markup and same-origin CSS for layout reference.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

/** Runs in the page: returns sanitized markup and same-origin CSS, each within a fixed cap. */
export function layoutSnapshot(doc = document) {
  const htmlCap = 400000, cssCap = 1500000;
  const clone = doc.documentElement.cloneNode(true);
  const drop = new Set(["script", "noscript", "iframe", "object", "embed"]);
  for (const element of [...clone.querySelectorAll("*")]) {
    const tag = element.tagName.toLowerCase();
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    const name = (element.getAttribute("name") ?? "").toLowerCase();
    if (drop.has(tag) || (tag === "input" && type === "hidden") || (tag === "meta" && /token|csrf/.test(name))) {
      element.remove();
      continue;
    }
    for (const attribute of [...element.attributes]) {
      const key = attribute.name.toLowerCase();
      if (key.startsWith("on") || key === "nonce" || key === "integrity") element.removeAttribute(attribute.name);
    }
    if (tag === "input" || tag === "textarea" || tag === "option") element.removeAttribute("value");
  }
  const markup = clone.outerHTML;
  const html = markup.length > htmlCap ? markup.slice(0, htmlCap) + "<!-- truncated -->" : markup;
  const rules = [];
  let size = 0;
  for (const sheet of doc.styleSheets) {
    let list;
    try { list = [...sheet.cssRules]; } catch { continue; }
    for (const rule of list) {
      if (size > cssCap) break;
      rules.push(rule.cssText);
      size += rule.cssText.length + 1;
    }
  }
  return { html, css: rules.join("\n").slice(0, cssCap) };
}
