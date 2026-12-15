// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { configuredCatalog } from "../src/project/catalog-source.ts";
import { playbookDigest, projectArchitectureImport, rawProjectDigest, revisionDigest } from "../src/project/tenant-catalog.ts";

async function main() {
  const [command, file, expected, expectedArchitecture, ...extra] = process.argv.slice(2);
  if (!file || extra.length || (command !== "review" && command !== "install") ||
      (command === "review" ? expected !== undefined :
        !playbookDigest.safeParse(expected).success || !playbookDigest.safeParse(expectedArchitecture).success))
    return "Usage: project-architecture review <file> | install <file> <reviewed-project-digest> <reviewed-architecture-digest>";
  if (!process.env.TF4_CATALOG_TENANT || !process.env.TF4_DATABASE_URL)
    return "Set the authorized TF4 tenant and database connection explicitly.";
  const catalog = configuredCatalog()!;
  const input = projectArchitectureImport.parse(parse(await readFile(file, "utf8"), { maxAliasCount: 0 }));
  const project = await catalog.store.project(input.project);
  if (!project || !("target" in project) || project.source.commit !== input.sourceCommit || project.architecture)
    return "No matching conversion project without an architecture contract.";
  const architectureDigest = revisionDigest(input.architecture);
  if (command === "review") {
    console.log(JSON.stringify({ tenant: catalog.tenant, project: input.project, projectDigest: rawProjectDigest(project), architectureDigest }));
  } else {
    if (architectureDigest !== expectedArchitecture) return "Architecture changed; review again before installing.";
    if (!await catalog.store.installProjectArchitecture(input, expected!)) return "Project changed; review again before installing.";
    console.log(JSON.stringify({ tenant: catalog.tenant, project: input.project, architectureDigest, installed: true }));
  }
}

main().then(error => {
  if (error) { console.error(error); process.exitCode = 1; }
}, () => { console.error("Project architecture operation failed."); process.exitCode = 1; });
