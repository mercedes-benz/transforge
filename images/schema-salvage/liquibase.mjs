// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFile } from "node:fs/promises";
import { buildSchemaGraph } from "../../modules/graph-domain-builder/index.ts";
import { extractLiquibase } from "../../modules/salvage-java-decompiler/index.ts";

const [entry] = process.argv.slice(2);
if (!entry) throw new Error("A schema entry is required.");
const graph = buildSchemaGraph(await extractLiquibase("/workspace/source", entry));
await writeFile("/workspace/schema-graph.json", JSON.stringify(graph), { flag: "wx" });
