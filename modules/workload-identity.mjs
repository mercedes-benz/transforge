// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { Buffer } from "node:buffer";
import process from "node:process";
import { URLSearchParams } from "node:url";

const scopes = { postgres: "https://ossrdbms-aad.database.windows.net/.default", openai: "https://cognitiveservices.azure.com/.default" };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function projectedAssertion(file) {
  // Kubernetes rotates projected files via symlinks; read a fresh, bounded assertion on every exchange.
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Expected a projected identity file.");
    const buffer = Buffer.alloc(16_385);
    const { bytesRead } = await handle.read({ buffer });
    if (bytesRead >= buffer.length) throw new Error("Projected assertion exceeds the size limit.");
    return buffer.toString("utf8", 0, bytesRead).trim();
  } finally { await handle.close(); }
}

export function workloadIdentity(audience, env = process.env, exchange = globalThis.fetch, clock = Date.now) {
  const scope = Object.hasOwn(scopes, audience) ? scopes[audience] : undefined;
  const { AZURE_TENANT_ID: tenant, AZURE_CLIENT_ID: client, AZURE_FEDERATED_TOKEN_FILE: file } = env;
  if (!scope || !uuid.test(tenant ?? "") || !uuid.test(client ?? "") || !file?.startsWith("/"))
    throw new Error("Azure Workload Identity requires valid tenant, client and projected token file settings.");
  let current, pending;
  async function refresh() {
    try {
      const assertion = await projectedAssertion(file);
      if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(assertion)) throw new Error("Invalid assertion.");
      const response = await exchange(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
        method: "POST", redirect: "error", signal: globalThis.AbortSignal.timeout(10_000),
        body: new URLSearchParams({ client_id: client, scope, grant_type: "client_credentials",
          client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", client_assertion: assertion }),
      });
      if (!response.ok) throw new Error("Token exchange rejected.");
      const { access_token: value, expires_in: expires, token_type: type } = await response.json();
      if (typeof value !== "string" || !/^[A-Za-z0-9._~+/-]{1,32768}={0,2}$/.test(value) ||
        type?.toLowerCase() !== "bearer" || !Number.isInteger(expires) || expires < 1 || expires > 86400)
        throw new Error("Invalid token response.");
      current = { value, refreshAt: clock() + Math.max(0, expires * 1000 - 60_000) };
      return value;
    } catch {
      throw new Error("Azure Workload Identity token exchange failed.");
    }
  }
  return async () => {
    if (current && clock() < current.refreshAt) return current.value;
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
  };
}
