// Implements resolve.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Playbook } from "../playbook/schema.ts";
import type { Project } from "./schema.ts";

/** Describes asset Policy. */
export type AssetPolicy = "original-recreation" | "decoded-original";
/** Describes resolved Project. */
export interface ResolvedProject { project: Project; playbook: Playbook; assetPolicy: AssetPolicy }

/** Joins project facts with the playbook's technology knowledge and enforces cross-file rules. */
export function resolveProject(project: Project, playbook: Playbook): ResolvedProject {
  const known = new Set(playbook.salvage.categories.map(item => item.id));
  const unknown = Object.keys(project.salvage.sources).filter(id => !known.has(id));
  if (unknown.length) throw new Error(`Project declares sources for categories the playbook does not define: ${unknown.join(", ")}.`);
  const missing = playbook.salvage.categories.filter(item => item.required && !project.salvage.sources[item.id]).map(item => item.id);
  if (missing.length) throw new Error(`Project must declare sources for required categories: ${missing.join(", ")}.`);
  const assetPolicy = project.assetPolicy ?? playbook.assetPolicy.default;
  if (assetPolicy === "decoded-original" && !project.assetPolicyApproval)
    throw new Error("The decoded-original asset policy requires assetPolicyApproval { by, reason } in the project data.");
  return { project, playbook, assetPolicy };
}
