// Reads console JSON requests and sends bounded JSON responses.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";

/** JSON response produced by a matched Console route. */
export type JsonRouteResponse = readonly [status: number, data: unknown];

/** Reads a same-origin console JSON request within the configured limit. */
export async function body(req: IncomingMessage, limit = 2048) {
  if (req.headers["content-type"] !== "application/json" || req.headers["x-tf4-console"] !== "1") return;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for await (const chunk of req as AsyncIterable<Uint8Array>) {
      length += chunk.byteLength;
      if (length > limit) return;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch { return; }
}

/** Sends a console JSON response. */
export function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
}

/** Reads a resolved file before committing a success response. */
export async function sendFile(res: ServerResponse, file: string, type: string) {
  const bytes = await readFile(file);
  res.writeHead(200, { "Content-Type": type }).end(bytes);
}
