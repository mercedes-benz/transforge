// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout } from "node:timers/promises";
import { azureOpenAiEndpoint, executionPolicy } from "../../src/config/env.ts";

const maxRetryDelay = 60_000;
const retryHeaders = ["retry-after", "retry-after-ms", "x-ms-retry-after-ms"];

function retryDelay(headers, attempt) {
  const seconds = headers.get("retry-after");
  const standard = seconds && (/^\d+$/.test(seconds) ? Number(seconds) * 1_000 : Date.parse(seconds) - Date.now());
  const millisecondDelays = retryHeaders.slice(1).map(name => {
    const value = headers.get(name);
    return value && /^\d+$/.test(value) ? Number(value) : 0;
  });
  return Math.max(1_000 * 2 ** attempt, Number(standard) || 0, ...millisecondDelays);
}

export async function azureResponses({ endpoint, deployment, token, model, policy = executionPolicy(),
  bodyLimit = policy.limits.providerBytes, request = fetch, wait = setTimeout }) {
  if (!azureOpenAiEndpoint.safeParse(endpoint).success || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(deployment))
    throw new Error("Invalid Azure OpenAI endpoint or deployment.");
  const server = createServer(async (incoming, outgoing) => {
    if (incoming.method !== "POST" || incoming.url !== "/responses") return outgoing.writeHead(404).end();
    try {
      let length = 0;
      const chunks = [];
      for await (const chunk of incoming) {
        length += chunk.length;
        if (length > bodyLimit) return outgoing.writeHead(413).end();
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!body || Array.isArray(body) || typeof body !== "object" || typeof body.model !== "string")
        return outgoing.writeHead(400).end();
      if (model !== undefined && body.model !== model) return outgoing.writeHead(400).end();
      body.model = deployment;
      const signal = globalThis.AbortSignal.timeout(10 * 60_000);
      let response;
      for (let attempt = 0; ; attempt++) {
        response = await request(`${endpoint}/openai/v1/responses`, {
          method: "POST", redirect: "error", signal,
          headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" }, body: JSON.stringify(body),
        });
        if (response.status !== 429 || attempt >= policy.limits.providerRetries) break;
        const delay = retryDelay(response.headers, attempt);
        if (delay > maxRetryDelay) break;
        await response.body?.cancel();
        await wait(delay, undefined, { signal });
      }
      const headers = { "content-type": response.headers.get("content-type") ?? "application/json" };
      for (const name of retryHeaders) {
        const value = response.headers.get(name);
        if (value) headers[name] = value;
      }
      outgoing.writeHead(response.status, headers);
      if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
      else outgoing.end();
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref();
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => {
    server.close();
    server.closeAllConnections();
  } };
}
