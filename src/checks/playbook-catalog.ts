// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { containedFile } from "../console/artifacts.ts";
import { consolePlaybooks, playbookFiles } from "../console/metadata.ts";
import { loadPlaybook } from "../playbook/schema.ts";

export async function checkPlaybookCatalog(repo: string) {
  const metadata = await consolePlaybooks(repo);
  const entries = await playbookFiles(repo, ".yaml");
  return Promise.all([...metadata].map(async ([id, { workflow }]) => {
    const relative = entries.get(id);
    const file = relative && await containedFile(repo, relative);
    if (!file) throw new Error("Missing playbook definition.");
    const parsed = workflow === "tf4.run" ? await loadPlaybook(file) : await loadTwinPlaybook(file);
    if (parsed.id !== id) throw new Error("Playbook ID does not match its filename.");
    return id;
  }));
}
