// Renders a presentation SVG from validated selections of recorded evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { layers } from "./architecture-model.ts";
import { escapeArchitectureXml as escape } from "./architecture-render.ts";

const id = z.string().min(1).max(5000);
export const presentationModel = z.object({
  side: z.enum(["baseline", "candidate"]), revision: z.string().regex(/^[a-f0-9]{40}$/),
  components: z.array(z.object({ id, name: id, layer: z.enum(layers) })).max(25000),
  relations: z.array(z.object({ from: id, to: id, label: id })).max(50000),
});
const planSchema = z.strictObject({
  components: z.array(id).min(1).max(12),
  relations: z.array(z.number().int().nonnegative()).max(16),
});
const colors = ["#67e8f9", "#c4b5fd", "#6ee7b7", "#fcd34d", "#f9a8d4"];
const shorten = (value: string, length: number) => {
  const chars = [...value];
  return escape(chars.length > length ? chars.slice(0, length - 1).join("") + "…" : value);
};

/** Only IDs and edge indexes are agent-authored; all visible text comes from the model. */
export function renderArchitecturePresentation(model: z.infer<typeof presentationModel>, proposal: unknown) {
  const plan = planSchema.parse(proposal);
  if (new Set(plan.components).size !== plan.components.length || new Set(plan.relations).size !== plan.relations.length)
    throw new Error("Duplicate architecture selection.");
  const byId = new Map(model.components.map(node => [node.id, node]));
  const nodes = new Map(plan.components.map((id, index) => {
    const component = byId.get(id);
    if (!component) throw new Error("Unknown architecture component.");
    return [id, { ...component, x: 48 + index % 3 * 320, y: 142 + Math.floor(index / 3) * 142 }];
  }));
  const edges = plan.relations.map(index => {
    const relation = model.relations[index];
    const from = relation && nodes.get(relation.from), to = relation && nodes.get(relation.to);
    if (!from || !to) throw new Error("Unknown architecture relation or missing endpoint.");
    const self = from === to, sameRow = from.y === to.y, right = to.x > from.x;
    const x1 = from.x + (sameRow ? right || self ? 264 : 0 : 132), y1 = from.y + (sameRow ? 35 : to.y > from.y ? 70 : 0);
    const x2 = to.x + (sameRow ? right ? 0 : 264 : 132), y2 = to.y + (sameRow ? 35 : to.y > from.y ? 0 : 70);
    const route = self ? `M ${x1} ${y1} h 18 v -52 h -36 v 17` :
      `M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
    return `<path d="${route}" fill="none" stroke="#94a3b8" stroke-width="2" marker-end="url(#arrow)"><title>${escape(relation.label)}</title></path>`;
  });
  const cards = [...nodes.values()].map(({ x, y, name, layer }) => {
    const color = colors[layers.indexOf(layer)]!;
    return `<g><title>${escape(name)}</title><rect x="${x}" y="${y}" width="264" height="70" rx="12" fill="#1e293b" stroke="${color}"/><text x="${x + 16}" y="${y + 26}" font-size="13" fill="${color}">${layer}</text><text x="${x + 16}" y="${y + 51}" font-size="17" fill="#f8fafc">${shorten(name, 25)}</text></g>`;
  });
  const height = 150 + 142 * Math.ceil(nodes.size / 3);
  const title = model.side === "baseline" ? "Current architecture" : "Target architecture";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="${height}" viewBox="0 0 1000 ${height}" role="img"><title>${title}</title><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10Z" fill="#94a3b8"/></marker></defs><rect width="100%" height="100%" rx="18" fill="#0f172a"/><g font-family="sans-serif"><text x="48" y="62" fill="#f8fafc" font-size="34" font-weight="700">${title}</text><text x="48" y="98" fill="#cbd5e1" font-size="16">Selected static evidence · ${model.revision.slice(0, 12)} · ${nodes.size}/${model.components.length} components</text>${edges.join("")}${cards.join("")}</g></svg>\n`;
}
