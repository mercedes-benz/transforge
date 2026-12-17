// Implements graph embeddings.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { graphEmbedder } from "../modules/graph-domain-builder/embedding.ts";
import { PostgresGraph } from "../modules/graph-domain-builder/index.ts";
import { modelJobEmbedding } from "./agents/graph-embedding.ts";
import { databaseUrlFromEnv } from "./esb/dbos.ts";

const [command, ...args] = process.argv.slice(2);
const graph = new PostgresGraph(databaseUrlFromEnv());
const model = process.env.CODEX_EMBEDDING_MODEL?.trim();
if (model === "") throw new Error("CODEX_EMBEDDING_MODEL must name a deployment or be unset.");
const embed = graphEmbedder(model, modelJobEmbedding);

if (command === "backfill" && !args.length) {
  console.log(`Graph embeddings updated: ${await graph.backfillEmbeddings(embed, model && `codex:${model}`)}`);
} else if (command === "search" && args.length === 1 && args[0]?.trim()) {
  const embedding = await embed(args[0]);
  console.log(JSON.stringify(embedding ? await graph.similar(embedding) : []));
} else {
  console.error("Usage: node --import tsx src/graph-embeddings.ts backfill | search <text>");
  process.exitCode = 1;
}
