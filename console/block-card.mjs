// Implements block card.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

const paths = {
  storage: "M3 5h18l-3 15H6ZM3 5c0 3 18 3 18 0M12 9v6m-3-3 3 3 3-3",
  transfer: "M3 8h17m-4-4 4 4-4 4M21 16H4m4 4-4-4 4-4",
  mail: "M3 5h18v14H3ZM3 5l9 8 9-8",
  identity: "M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Zm-2-10 2 2 4-5",
  report: "M6 2h8l4 4v16H6ZM14 2v5h4M9 12h6m-6 4h6",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 6v6l4 2",
  database: "M4 6v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0M4 6c0 5 16 5 16 0S4 1 4 6Z",
  inventory: "M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10m-4-17 9 5",
};

/** Returns block Card. */
export function blockCard({ icon, title, subtitle }) {
  const card = el("section", undefined, "integration-card");
  const header = el("header");
  const ns = "http://www.w3.org/2000/svg";
  const svg = globalThis.document.createElementNS(ns, "svg");
  const path = globalThis.document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", Object.hasOwn(paths, icon) ? paths[icon] : paths.inventory);
  svg.append(path);
  header.append(svg, el("h3", title));
  card.append(header, el("p", subtitle, "integration-subtitle"));
  return card;
}
