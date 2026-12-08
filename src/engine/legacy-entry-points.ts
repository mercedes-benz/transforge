// Implements legacy entry points.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";

const symbol = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 24);

/** Returns legacy Entry Points. */
export function legacyEntryPoints(inventory: LegacyInventory, sourceCommit: string) {
  const screens = new Set(inventory.screenClasses.filter(screen => screen.classification === "forward-target").map(screen => screen.id));
  const actions = inventory.nodes.filter(node => node.kind === "action").map(node => {
    const token = symbol(node.id);
    const name = `Action${token}`;
    return { unit: node.id, java: { key: `conversion.entry.${name}#handle/1`,
      file: `backend/src/main/java/conversion/entry/${name}.java` },
    api: { file: `web/src/api/${token}.ts`, exportName: `invoke${token}`, route: `/api/actions/${token}` } };
  }).sort((a, b) => a.unit < b.unit ? -1 : a.unit === b.unit ? 0 : 1);
  const byAction = new Map(actions.map(action => [action.unit, action.api]));
  const views = [...screens].sort().map(unit => {
    const token = symbol(unit);
    const requiredApi = inventory.links.filter(link => link.to === unit && link.label === "renders" && byAction.has(link.from))
      .map(link => link.from).sort().map(id => byAction.get(id)!);
    return { unit, file: `web/src/screens/${token}.tsx`, exportName: `Screen${token}`, requiredApi };
  });
  const payload = { version: 1 as const, sourceCommit, actions, screens: views };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}

/** Describes legacy Entry Points. */
export type LegacyEntryPoints = ReturnType<typeof legacyEntryPoints>;
