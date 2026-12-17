// Implements embedding.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { DomainGraph } from "./index.ts";

/** Describes embedding. */
export type Embedding = { model: string; values: number[] };
/** Describes embed. */
export type Embed = (text: string) => Promise<Embedding | undefined>;
/** Defines local Model. */
export const localModel = "hashed-trigram-v1";
/** Defines local Dimensions. */
export const localDimensions = 1536;

/** Returns graph Text. */
export function graphText(graph: DomainGraph) {
  return [...graph.nodes.map(({ kind, name }) => `${kind} ${name}`), ...graph.links.map(({ label }) => label)].sort().join("\n");
}

/** Returns trigram Embedding. */
export function trigramEmbedding(text: string): Embedding | undefined {
  const values = Array<number>(localDimensions).fill(0);
  for (const word of text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const chars = [...`^${word}$`];
    for (let i = 0; i + 2 < chars.length; i++) {
      let hash = 2166136261;
      for (const ch of chars.slice(i, i + 3)) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619);
      const index = (hash >>> 0) % localDimensions;
      values[index] = values[index]! + 1;
    }
  }
  const norm = Math.hypot(...values);
  return norm ? { model: localModel, values: values.map(value => value / norm) } : undefined;
}

/** Returns graph Embedder. */
export function graphEmbedder(model?: string, remote?: (model: string, text: string) => Promise<number[]>): Embed {
  return async text => {
    if (!text.trim()) return;
    if (model === undefined) return trigramEmbedding(text);
    if (!model.trim()) throw new Error("CODEX_EMBEDDING_MODEL must name a deployment or be unset.");
    if (!remote) throw new Error("A configured embedding model requires an isolated model Job.");
    return { model: `codex:${model}`, values: await remote(model, text) };
  };
}

/** Returns vector Literal. */
export function vectorLiteral(values: number[]) {
  if (!values.length || values.length > 4096 ||
    values.some(value => !Number.isFinite(value) || Math.abs(value) > 3.4e38) ||
    values.every(value => Math.fround(value) === 0)) throw new Error("Invalid embedding vector.");
  return JSON.stringify(values);
}
