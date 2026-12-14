// Implements legacy entry points.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import type { BackendTarget } from "../playbook/target-stack.ts";

const symbol = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 24);

/** Returns legacy Entry Points. */
export function legacyEntryPoints(inventory: LegacyInventory, sourceCommit: string, backend?: "spring-boot"): JavaEntryPoints;
export function legacyEntryPoints(inventory: LegacyInventory, sourceCommit: string, backend: BackendTarget): LegacyEntryPoints;
export function legacyEntryPoints(inventory: LegacyInventory, sourceCommit: string, backend: BackendTarget = "spring-boot"): LegacyEntryPoints {
  const screens = new Set(inventory.screenClasses.filter(screen => screen.classification === "forward-target").map(screen => screen.id));
  const actions = inventory.nodes.filter(node => node.kind === "action").map(node => {
    const token = symbol(node.id);
    const name = `Action${token}`;
    const api = { file: `web/src/api/${token}.ts`, exportName: `invoke${token}`, route: `/api/actions/${token}` };
    return backend === "aspnet-core" ?
      { unit: node.id, dotnet: { key: `Conversion.Entry.${name}#Handle/1`, file: `backend/src/Conversion/Entry/${name}.cs` }, api } :
      { unit: node.id, java: { key: `conversion.entry.${name}#handle/1`,
        file: `backend/src/main/java/conversion/entry/${name}.java` }, api };
  }).sort((a, b) => a.unit < b.unit ? -1 : a.unit === b.unit ? 0 : 1);
  const byAction = new Map(actions.map(action => [action.unit, action.api]));
  const views = [...screens].sort().map(unit => {
    const token = symbol(unit);
    const requiredApi = inventory.links.filter(link => link.to === unit && link.label === "renders" && byAction.has(link.from))
      .map(link => link.from).sort().map(id => byAction.get(id)!);
    return { unit, file: `web/src/screens/${token}.tsx`, exportName: `Screen${token}`, requiredApi };
  });
  return bindLegacyEntryPoints(sourceCommit, actions, views, backend === "aspnet-core" ? backend : undefined);
}

type Handler = { key: string; file: string };
type EntryAction = { unit: string; api: { file: string; exportName: string; route: string } } &
  ({ java: Handler } | { dotnet: Handler });

/** Returns the backend handler of an entry-point action for either target. */
export const entryHandler = (action: { java: Handler } | { dotnet: Handler }): Handler => "java" in action ? action.java : action.dotnet;

/** Returns the backend that a frozen entry-point contract was planned for. */
export const contractBackend = (contract: { backend?: "aspnet-core" }): BackendTarget => contract.backend ?? "spring-boot";

/** Binds entry-point actions and screens into a frozen, hashed payload. */
export function bindLegacyEntryPoints<A extends EntryAction>(sourceCommit: string, actions: A[],
  screens: { unit: string; file: string; exportName: string; requiredApi: A["api"][] }[], backend?: "aspnet-core") {
  const payload = { version: 1 as const, sourceCommit, ...(backend && { backend }), actions, screens };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}

/** Describes legacy Entry Points. */
export type LegacyEntryPoints = ReturnType<typeof bindLegacyEntryPoints<EntryAction>>;
type JavaEntryPoints = ReturnType<typeof bindLegacyEntryPoints<EntryAction & { java: Handler }>>;
