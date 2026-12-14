// Implements embedding.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFileSync } from "node:fs";
import { dirs, readPrompt, readTask, writeOutputs } from "./contract.mjs";

const errorCodes = new Set(["BadRequest", "DeploymentNotFound", "InvalidApiVersionParameter", "InvalidRequest",
  "OperationNotSupported", "Unauthorized", "invalid_request_error", "model_not_found", "context_length_exceeded",
  "rate_limit_exceeded", "invalid_api_key"]);
const errorMessages = [
  [/\b(?:api-version|api version)\b/i, "Check the endpoint API version."],
  [/\b(?:deployment|model)\b.{0,80}\b(?:not found|does not exist|not supported)\b/i, "Check the embedding deployment name and model."],
  [/\b(?:token limit|maximum context length|too many tokens)\b/i, "Input exceeds the provider token limit."],
  [/\b(?:api key|subscription key|authentication)\b/i, "Check embedding authentication."],
  [/\bdimensions\b/i, "Check the embedding dimensions supported by the deployment."],
];

async function providerFailure(response) {
  let details = {};
  const reader = response.body?.getReader();
  if (reader) {
    try {
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if ((size += value.byteLength) > 8192) break;
        chunks.push(value);
      }
      if (size <= 8192) details = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.error ?? {};
    } catch { /* Keep the HTTP status when no usable error envelope is available. */ }
    finally { await reader.cancel().catch(() => {}); }
  }
  const code = errorCodes.has(details.code) ? details.code : undefined;
  const message = typeof details.message === "string" && errorMessages.find(([pattern]) => pattern.test(details.message))?.[1];
  return `Embedding endpoint returned HTTP ${response.status}${code ? ` (${code})` : ""}.${message ? ` ${message}` : ""}`;
}

export async function requestEmbedding(model, input, env, send = fetch) {
  const { CODEX_API_KEY, CODEX_BASE_URL, TF4_EMBEDDING_BASE_URL } = env;
  const url = new URL(TF4_EMBEDDING_BASE_URL || CODEX_BASE_URL);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    !CODEX_API_KEY || typeof model !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model)) throw new Error();
  url.pathname = url.pathname.replace(/\/$/, "") + "/embeddings";
  const response = await send(url, { method: "POST", redirect: "error", signal: globalThis.AbortSignal.timeout(30_000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${CODEX_API_KEY}` },
    body: JSON.stringify({ model, input: input.slice(0, 8000) }) });
  if (!response.ok) return { summary: await providerFailure(response) };
  const data = await response.json();
  const values = data?.data?.[0]?.embedding;
  if (!Array.isArray(values) || values.length < 1 || values.length > 4096 || !values.every(Number.isFinite))
    throw new Error();
  return { values, tokens: Number.isSafeInteger(data.usage?.prompt_tokens) && data.usage.prompt_tokens >= 0 ? data.usage.prompt_tokens : 0 };
}

if (process.argv[1] === import.meta.filename) {
  const startedAt = new Date().toISOString();
  const { model } = readTask();
  const receipt = { runtime: "embedding", model, usage: { input: 0, cached: 0, output: 0 }, startedAt };
  let status = "failed", summary = "Embedding request failed.";
  try {
    const result = await requestEmbedding(model, readPrompt(), process.env);
    if (result.summary) summary = result.summary;
    else {
      writeFileSync(`${dirs.output}/embedding.json`, JSON.stringify(result.values));
      receipt.usage.input = result.tokens;
      status = "completed";
      summary = "Embedding recorded.";
    }
  } catch { /* Never emit endpoint details or response contents. */ }
  writeOutputs({ status, summary, receipt: { ...receipt, finishedAt: new Date().toISOString() } });
}
