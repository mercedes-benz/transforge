// Renders the same static layout as native Draw.io XML and a passive SVG preview.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { ArchitectureModel } from "./architecture-model.ts";

const palette = ["#2563eb", "#6d28d9", "#047857", "#b45309", "#0e7490"];
const width = 1336, box = 232, height = 48, stride = 262, top = 130;
export const escapeArchitectureXml = (value: string) => [...value].filter(char => {
  const code = char.codePointAt(0)!;
  return code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
}).join("")
  .replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!);
const escape = escapeArchitectureXml;
const short = (value: string) => {
  const chars = [...value];
  return chars.length > 29 ? chars.slice(0, 28).join("") + "…" : value;
};

function layout(model: ArchitectureModel, limit: number) {
  const lanes = model.layers.map((layer, column) => {
    const all = model.components.filter(component => component.layer === layer);
    const x = 28 + column * stride, color = palette[column]!;
    return { layer, x, color, total: all.length, nodes: all.slice(0, limit).map((component, row) => ({
      ...component, x, y: top + row * 65, color,
    })) };
  });
  return { lanes, nodes: lanes.flatMap(lane => lane.nodes), height: top + Math.max(1, ...lanes.map(lane => lane.nodes.length)) * 65 + 42 };
}

const title = (model: ArchitectureModel) => model.side === "baseline" ? "Baseline architecture" : "Candidate architecture";
const summary = (model: ArchitectureModel) => `Static evidence • ${model.revision.slice(0, 12)} • ${model.provenance.trackedFiles} tracked files • ${model.provenance.assets?.length ?? 0} asset receipts`;

function page(model: ArchitectureModel, name: string, limit: number, includeRelations: boolean) {
  const view = layout(model, limit);
  const ids = new Map(view.nodes.map((node, index) => [node.id, `node-${index}`]));
  const vertex = (id: string, label: string, style: string, x: number, y: number, w: number, h: number) =>
    `<mxCell id="${id}" value="${escape(label)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;
  const headers = view.lanes.map(lane => vertex(`lane-${lane.layer}`, `${lane.layer} · ${lane.total}`,
    `rounded=1;html=0;fillColor=${lane.color};strokeColor=none;fontColor=#ffffff;fontStyle=1;`, lane.x, 81, box, 33));
  const nodes = view.nodes.map(node => vertex(ids.get(node.id)!, node.name,
    `rounded=1;whiteSpace=wrap;html=0;fillColor=#f8fafc;strokeColor=${node.color};`, node.x, node.y, box, height));
  const edges = includeRelations ? model.relations.flatMap(({ from, to, label }, index) => {
    const a = ids.get(from), b = ids.get(to);
    return a && b ? [`<mxCell id="edge-${index}" value="${escape(label)}" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=0;endArrow=open;strokeColor=#64748b;" edge="1" parent="1" source="${a}" target="${b}"><mxGeometry relative="1" as="geometry"/></mxCell>`] : [];
  }) : [];
  const heading = vertex("title", `${title(model)} — ${summary(model)}`, "text;html=0;align=left;fontSize=21;fontStyle=1;", 28, 20, width - 56, 49);
  return `<diagram id="${name}" name="${name}"><mxGraphModel page="1" pageWidth="${width}" pageHeight="${view.height}"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${[heading, ...headers, ...nodes, ...edges].join("")}</root></mxGraphModel></diagram>`;
}

/** Serializes native editable cells, including a complete inventory and its known relationships. */
export function drawio(model: ArchitectureModel) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="TransForge" compressed="false">${page(model, "Overview", 9, false)}${page(model, "Inventory", Infinity, true)}</mxfile>\n`;
}

/** Renders a bounded overview with no active content, references or external assets. */
export function architectureSvg(model: ArchitectureModel, dark = false) {
  const view = layout(model, 9);
  const ink = dark ? "#e2e8f0" : "#0f172a", muted = dark ? "#94a3b8" : "#475569";
  const background = dark ? "#111827" : "#f1f5f9", card = dark ? "#1e293b" : "#fff";
  const body = view.lanes.map(({ x, layer, color, total, nodes }) =>
    `<rect x="${x}" y="81" width="${box}" height="33" rx="6" fill="${color}"/><text x="${x + 12}" y="103" fill="white" font-size="15" font-weight="600">${layer} · ${total}</text>` +
    nodes.map(node => `<rect x="${x}" y="${node.y}" width="${box}" height="${height}" rx="6" fill="${card}" stroke="${color}"/><text x="${x + 12}" y="${node.y + 29}" font-size="14" fill="${ink}">${escape(short(node.name))}</text>`).join("") +
    (total > nodes.length ? `<text x="${x + 12}" y="${top + nodes.length * 65 + 13}" font-size="13" fill="${muted}">+${total - nodes.length} in editable inventory</text>` : "")).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${view.height}" viewBox="0 0 ${width} ${view.height}" role="img"><title>${title(model)}</title><rect width="100%" height="100%" fill="${background}"/><g font-family="sans-serif"><text x="28" y="36" fill="${ink}" font-size="26" font-weight="700">${title(model)}</text><text x="28" y="62" font-size="14" fill="${muted}">${escape(summary(model))}</text>${body}</g></svg>\n`;
}

export function architectureHtml(model: ArchitectureModel) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title(model)}</title><style>body{margin:0;background:#111827}svg{display:block;width:100%;height:auto}</style></head><body>${architectureSvg(model, true)}</body></html>\n`;
}
