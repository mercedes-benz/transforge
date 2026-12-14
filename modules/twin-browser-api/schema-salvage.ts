// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { liquibaseAnalyzer } from "../salvage-java-decompiler/analyzer.ts";
import type { loadTwinPlaybook } from "./playbook.ts";

export async function salvageLocalGraph(salvage: Awaited<ReturnType<typeof loadTwinPlaybook>>["salvage"], sourceRoot: string, runDir: string) {
  if (!salvage.liquibase) throw new Error("The playbook has no local schema salvage configuration.");
  const schema = await liquibaseAnalyzer.analyze(sourceRoot, salvage.liquibase);
  await writeFile(path.join(runDir, "schema-analysis.json"), JSON.stringify(schema, null, 2));
  return schema.graph;
}
