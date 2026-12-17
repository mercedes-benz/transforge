// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { ClientConfig } from "pg";
import { workloadIdentity } from "./workload-identity.mjs";
import { executionPolicy } from "../src/config/env.ts";

export function databaseLimits(caps: { max?: number; connectionTimeoutMillis?: number; statement_timeout?: number } = {},
  env = process.env) {
  const limits = executionPolicy(env.TF4_EXECUTION_POLICY).limits;
  return { max: Math.min(caps.max ?? Infinity, limits.dbPool),
    connectionTimeoutMillis: Math.min(caps.connectionTimeoutMillis ?? Infinity, limits.dbConnectMs),
    statement_timeout: Math.min(caps.statement_timeout ?? Infinity, limits.dbStatementMs) };
}

export function azurePostgres(url: string) {
  return /^[a-z0-9][a-z0-9-]*\.postgres\.database\.azure\.com$/.test(new URL(url).hostname);
}

let cachedIdentity: (() => Promise<string>) | undefined;
export function databaseConnection(connectionString: string, env = process.env,
  tokenProvider = () => env === process.env ? cachedIdentity ??= workloadIdentity("postgres", env) : workloadIdentity("postgres", env)): ClientConfig {
  const url = new URL(connectionString);
  const azure = azurePostgres(connectionString);
  const auth = env.TF4_AZURE_POSTGRES_AUTH;
  if (auth !== undefined && auth !== "entra" && auth !== "password") throw new Error("Invalid Azure PostgreSQL authentication mode.");
  if (!azure) return { connectionString };
  const invalidOption = [...url.searchParams].some(([key, value]) => key !== "sslmode" || value !== "verify-full");
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.username || !/^\/[^/]+$/.test(url.pathname) ||
    url.hash || invalidOption || (auth === "entra" && url.password))
    throw new Error("Invalid Azure PostgreSQL configuration; TLS certificate and hostname verification are required.");
  return { host: url.hostname, port: Number(url.port || 5432), database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username), ssl: { rejectUnauthorized: true },
    password: auth === "entra" ? tokenProvider() : decodeURIComponent(url.password) || undefined };
}
