// Implements embedding.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFileSync } from "node:fs";
import { dirs, readPrompt, readTask, writeOutputs } from "./contract.mjs";

const startedAt = new Date().toISOString();
const { model } = readTask();
const receipt = { runtime: "embedding", model, usage: { input: 0, cached: 0, output: 0 }, startedAt };
let status = "failed", summary = "Embedding request failed.";
try {
  const { CODEX_API_KEY, CODEX_BASE_URL } = process.env;
  const url = new URL(CODEX_BASE_URL);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    !CODEX_API_KEY || typeof model !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model)) throw new Error();
  url.pathname = url.pathname.replace(/\/$/, "") + "/embeddings";
  const response = await fetch(url, { method: "POST", redirect: "error", signal: globalThis.AbortSignal.timeout(30_000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${CODEX_API_KEY}` },
    body: JSON.stringify({ model, input: readPrompt().slice(0, 8000) }) });
  if (!response.ok) {
    await response.body?.cancel();
    summary = `Embedding endpoint returned HTTP ${response.status}.`;
  } else {
    const data = await response.json();
    const values = data?.data?.[0]?.embedding;
    if (!Array.isArray(values) || values.length < 1 || values.length > 4096 || !values.every(Number.isFinite))
      throw new Error();
    writeFileSync(`${dirs.output}/embedding.json`, JSON.stringify(values));
    receipt.usage.input = Number.isSafeInteger(data.usage?.prompt_tokens) && data.usage.prompt_tokens >= 0 ? data.usage.prompt_tokens : 0;
    status = "completed";
    summary = "Embedding recorded.";
  }
} catch { /* Never emit endpoint details or response contents. */ }
writeOutputs({ status, summary, receipt: { ...receipt, finishedAt: new Date().toISOString() } });
