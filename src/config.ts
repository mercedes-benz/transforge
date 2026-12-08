// Implements config.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";

/** Describes llm Env. */
export interface LlmEnv { apiKey: string; baseUrl: string; model: string }

/** Minimal dotenv reader: KEY=VALUE lines, optional quotes, `#` comments. Values are never logged. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trimStart().startsWith("#")) continue;
    out[match[1]!] = match[2]!.replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

/** Reads CODEX_API_KEY / CODEX_BASE_URL / CODEX_MODEL from the process environment or `.env.local`. */
export async function loadLlmEnv(file = path.resolve(".env.local")): Promise<LlmEnv> {
  const fromFile = parseEnv(await readFile(file, "utf8").catch(() => ""));
  const pick = (key: string) => process.env[key] || fromFile[key];
  const apiKey = pick("CODEX_API_KEY"), baseUrl = pick("CODEX_BASE_URL"), model = pick("CODEX_MODEL");
  const missing = [["CODEX_API_KEY", apiKey], ["CODEX_BASE_URL", baseUrl], ["CODEX_MODEL", model]].filter(([, value]) => !value).map(([key]) => key);
  if (missing.length) throw new Error(`Missing ${missing.join(", ")}; set them in the environment or .env.local.`);
  return { apiKey: apiKey!, baseUrl: baseUrl!, model: model! };
}
