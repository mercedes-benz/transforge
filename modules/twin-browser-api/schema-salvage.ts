// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { buildSchemaGraph } from "../graph-domain-builder/index.ts";
import { extractLiquibase } from "../salvage-java-decompiler/index.ts";
import type { loadTwinPlaybook } from "./playbook.ts";

export async function salvageLocalGraph(salvage: Awaited<ReturnType<typeof loadTwinPlaybook>>["salvage"], sourceRoot: string, runDir: string) {
  if (!salvage.liquibase) throw new Error("The playbook has no local schema salvage configuration.");
  const schema = await extractLiquibase(sourceRoot, salvage.liquibase);
  await writeFile(path.join(runDir, "liquibase.json"), JSON.stringify(schema, null, 2));
  return buildSchemaGraph(schema);
}
