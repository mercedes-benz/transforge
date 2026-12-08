// Resolves operator-provided project definitions alongside the bundled examples.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { containedFile } from "./artifacts.ts";

/** Returns the writable catalog directory. */
export function projectDirectory(repo: string, external = process.env.TF4_PROJECTS_DIR) {
  return external ? path.resolve(external) : path.join(repo, "projects");
}

/** Finds a definition without following symlinked project files. */
export async function projectDefinition(repo: string, id: string, external = process.env.TF4_PROJECTS_DIR) {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) return;
  return (await containedFile(projectDirectory(repo, external), `${id}.yaml`)) ??
    (external ? containedFile(projectDirectory(repo, ""), `${id}.yaml`) : undefined);
}
