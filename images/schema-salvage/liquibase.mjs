// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFile } from "node:fs/promises";
import { liquibaseAnalyzer } from "../../modules/salvage-java-decompiler/analyzer.ts";

const [entry] = process.argv.slice(2);
if (!entry) throw new Error("A schema entry is required.");
const analysis = await liquibaseAnalyzer.analyze("/workspace/source", entry);
await writeFile("/workspace/schema-graph.json", JSON.stringify(analysis.graph), { flag: "wx" });
await writeFile("/workspace/schema-analysis.json", JSON.stringify(analysis), { flag: "wx" });
