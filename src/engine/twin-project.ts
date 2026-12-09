// Loads the pinned source and runtime contract for twin projects.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";
import { formAuth } from "../project/legacy-auth.ts";
import { twinRelativePath as relative, twinRuntimeContract } from "./twin-contract.ts";

export const twinProjectSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  oldApplicationUrl: z.string().url().max(500).optional(),
  legacyAuth: formAuth.optional(),
  source: z.strictObject({ repo: relative, commit: z.string().regex(/^[a-f0-9]{40}$/) }),
  sourceFiles: z.array(relative).min(1).max(100),
  sourceRoot: relative,
  dependencyPins: z.record(
    z.string().regex(/^[a-zA-Z0-9@][a-zA-Z0-9@._:/-]{0,199}$/),
    z.string().regex(/^[0-9][a-zA-Z0-9._+-]{0,99}$/),
  ).optional(),
  runtimeContract: twinRuntimeContract.optional(),
  deployment: z.strictObject({
    fixtureRequirements: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)),
    driver: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).optional(),
  }),
}).refine(project => !project.legacyAuth || Boolean(project.oldApplicationUrl && project.deployment.driver),
  "Form authentication requires a legacy URL and a reviewed validation driver.");

export async function loadTwinProject(file: string) {
  return twinProjectSchema.parse(parse(await readFile(file, "utf8")));
}
