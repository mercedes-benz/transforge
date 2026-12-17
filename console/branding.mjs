// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export async function applyBranding(api) {
  try {
    const { branding } = await api("/api/config");
    const doc = globalThis.document;
    doc.title = `${branding.name} 4 Console`;
    for (const brand of doc.querySelectorAll(".brand")) {
      brand.querySelector("strong").textContent = branding.name;
      if (branding.logoUrl) brand.querySelector(".brand-mark").src = branding.logoUrl;
    }
    if (branding.themeCssUrl) {
      const style = doc.createElement("link");
      style.rel = "stylesheet";
      style.href = branding.themeCssUrl;
      doc.head.append(style);
    }
  } catch { /* Keep the default brand if configuration is unavailable. */ }
}
