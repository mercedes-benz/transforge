// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { loadTwinProject } from "../engine/twin-project.ts";
import { loadPlaybook } from "../playbook/schema.ts";
import { loadProject } from "../project/schema.ts";
import { containedFile, runId } from "./artifacts.ts";
import { containedProfilePlaybook } from "./metadata.ts";

const configuredProfile = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  label: z.string().min(1).max(100),
  kind: z.enum(["conversion", "twin"]).default("conversion"),
  project: z.string().endsWith(".yaml"),
  playbook: z.string().endsWith(".yaml"),
  reuse: runId.optional(),
  candidateRun: runId.optional(),
  history: z.array(runId).max(50).default([]),
  codeUrl: z.url({ protocol: /^https$/ }).optional(),
  prUrl: z.url({ protocol: /^https$/ }).optional(),
});
export type Profile = z.infer<typeof configuredProfile>;

/** Returns catalog. */
export async function catalog(repo: string, configuration?: string) {
  if (!configuration) return [];
  const profiles = z.array(configuredProfile).max(50).parse(JSON.parse(await readFile(configuration, "utf8")));
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error("Duplicate console profile.");
  return Promise.all(profiles.map(async profile => {
    const [project, playbook] = await Promise.all([containedFile(repo, profile.project), containedProfilePlaybook(repo, profile.playbook)]);
    if (!project || !playbook) throw new Error("Invalid console profile file.");
    const [projectData, playbookData] = profile.kind === "conversion"
      ? await Promise.all([loadProject(project), loadPlaybook(playbook)])
      : await Promise.all([loadTwinProject(project), loadTwinPlaybook(playbook)]);
    if (profile.kind === "twin" && (!("generation" in playbookData) || !playbookData.generation || profile.reuse))
      throw new Error("Twin profiles require a generation contract and cannot reuse browser-conversion salvage.");
    if (profile.kind === "conversion" && profile.candidateRun)
      throw new Error("Only twin profiles may rebuild a recorded candidate.");
    return { ...profile, project, playbook, projectName: projectData.name, playbookTitle: playbookData.title, playbookId: playbookData.id };
  }));
}
