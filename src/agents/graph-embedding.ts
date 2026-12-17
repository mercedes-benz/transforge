// Implements graph embedding.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CrossplaneRunner } from "./crossplane.ts";

const embeddingModel = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/);

/** Returns model Job Embedding. */
export async function modelJobEmbedding(model: string, text: string, control?: ConstructorParameters<typeof CrossplaneRunner>[1]) {
  const runtime = "embedding";
  const runsRoot = path.resolve(process.env.TF4_RUNS_DIR ?? "runs");
  await mkdir(runsRoot, { recursive: true });
  const runDir = await mkdtemp(path.join(runsRoot, "embedding-"));
  try {
    const runner = new CrossplaneRunner({ runsRoot, runDir, runtime, images: { [runtime]: "tf4/agent-embedding:0.1.0" }, timeoutSeconds: 60 }, control);
    const { result, outputDir } = await runner.execute({
      runtime, label: "embedding", task: { model: embeddingModel.parse(model) }, prompt: text, budget: 8000,
    });
    if (result.status !== "completed") throw new Error(result.summary);
    const values: unknown = JSON.parse(await readFile(path.join(outputDir, "embedding.json"), "utf8"));
    const vector = z.array(z.number()).min(1).max(4096).parse(values);
    if (model === "text-embedding-3-large" && vector.length !== 3072)
      throw new Error("text-embedding-3-large must return a 3072-dimensional vector.");
    return vector;
  } finally {
    await rm(runDir, { recursive: true });
  }
}
