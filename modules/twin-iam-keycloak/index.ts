// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const metadata = z.object({ issuer: z.string(), token_endpoint: z.url() });
const token = z.object({ access_token: z.string().min(1), token_type: z.string().regex(/^Bearer$/i) });

/** Returns client Access Token. */
export async function clientAccessToken(issuer: URL, clientId: string, clientSecret: string, signal = AbortSignal.timeout(15_000)) {
  if (!clientId || !clientSecret) throw new Error("Fixture client credentials are required.");
  if (issuer.protocol !== "https:" && !(issuer.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(issuer.hostname)))
    throw new Error("OIDC fixture issuer must use HTTPS or loopback.");
  if (issuer.username || issuer.password || issuer.search || issuer.hash) throw new Error("Invalid OIDC issuer URL.");
  const normalized = issuer.href.replace(/\/$/, "");
  const discovery = await fetch(`${normalized}/.well-known/openid-configuration`, { signal, redirect: "error" });
  if (!discovery.ok) throw new Error(`OIDC discovery returned HTTP ${discovery.status}.`);
  const info = metadata.parse(await discovery.json());
  const endpoint = new URL(info.token_endpoint);
  if (info.issuer !== normalized || endpoint.origin !== issuer.origin || endpoint.username || endpoint.password)
    throw new Error("OIDC endpoint does not match the configured issuer.");
  const response = await fetch(endpoint, { method: "POST", signal, redirect: "error",
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }) });
  if (!response.ok) throw new Error(`OIDC token request returned HTTP ${response.status}.`);
  return token.parse(await response.json()).access_token;
}
