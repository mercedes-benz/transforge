// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { isDeepStrictEqual } from "node:util";
import { iterationDecision, repeatedFailures } from "../decision-rules/index.ts";

type side = "legacy" | "target";
/** Describes twin. */
export interface Twin { base: URL; headers?: Record<string, string> }
/** Describes api Case. */
export interface ApiCase {
  id: string;
  method: "GET" | "POST";
  path: string | Record<side, string>;
  body?: unknown;
  bodyBySide?: Record<side, unknown>;
  compare?: (value: unknown, side: side) => unknown;
  expectedStatus: number | Record<side, number>;
}

/** Returns response Projection. */
export function responseProjection(body: unknown, fields: string[], arrayCounts: string[]) {
  if (!body || typeof body !== "object") throw new Error("Expected a JSON object.");
  const record = body as Record<string, unknown>;
  const read = (key: string) => Object.hasOwn(record, key) ? record[key] : undefined;
  return [...fields.map(key => {
    const value = read(key);
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
      throw new Error(`Response omits required scalar field: ${key}.`);
    return value;
  }), ...arrayCounts.map(key => {
    const value = read(key);
    if (!Array.isArray(value)) throw new Error(`Response omits required array: ${key}.`);
    return value.length;
  })];
}

/** Compare Browser. */
export async function compareBrowser(twins: Record<side, Twin>, test: { id: string; paths: Record<side, string>; text?: Record<side, string>; selector?: Record<side, string> },
  observe: (url: URL, condition: { text: string } | { selector: string }) => Promise<boolean>) {
  const check = (side: side) => {
    const base = twins[side].base;
    const url = new URL(test.paths[side], base);
    if (url.origin !== base.origin || url.username || url.password || !["http:", "https:"].includes(url.protocol))
      throw new Error("Browser check must stay on the configured origin.");
    if (test.selector) return observe(url, { selector: test.selector[side] });
    if (test.text) return observe(url, { text: test.text[side] });
    throw new Error("Browser check requires a condition.");
  };
  const [legacy, target] = await Promise.all([check("legacy"), check("target")]);
  return { id: test.id, passed: legacy && target, legacy, target };
}

async function observe(twin: Twin, test: ApiCase, side: side) {
  const route = typeof test.path === "string" ? test.path : test.path[side];
  if (twin.base.username || twin.base.password || !["http:", "https:"].includes(twin.base.protocol)) throw new Error("Invalid twin base URL.");
  const url = new URL(route, twin.base);
  if (url.origin !== twin.base.origin) throw new Error("Twin requests are restricted to the configured origin.");
  const headers = new Headers(twin.headers);
  const body = test.bodyBySide ? test.bodyBySide[side] : test.body;
  headers.set("accept", "application/json");
  if (body !== undefined) headers.set("content-type", "application/json");
  const result = await fetch(url, { method: test.method, headers, redirect: "manual", signal: AbortSignal.timeout(20_000),
    body: body === undefined ? undefined : JSON.stringify(body) });
  const value = test.compare && result.ok ? test.compare(await result.json(), side) : undefined;
  return { status: result.status, value };
}

/** Compare Api. */
export async function compareApi(twins: Record<side, Twin>, test: ApiCase) {
  const [legacy, target] = await Promise.all([observe(twins.legacy, test, "legacy"), observe(twins.target, test, "target")]);
  const expected = typeof test.expectedStatus === "number" ? { legacy: test.expectedStatus, target: test.expectedStatus } : test.expectedStatus;
  const bodyMatches = test.compare && legacy.status < 300 && target.status < 300 ? isDeepStrictEqual(legacy.value, target.value) : undefined;
  return { id: test.id, passed: legacy.status === expected.legacy && target.status === expected.target && bodyMatches !== false,
    legacyStatus: legacy.status, targetStatus: target.status, expected, ...(bodyMatches === undefined ? {} : { bodyMatches }) };
}

/** Returns parity Loop. */
export async function parityLoop<T extends { id: string; passed: boolean }>(maxAttempts: number,
  attempt: (iteration: number) => Promise<T[]>, stagnationWindow = 2) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error("Parity requires at least one attempt.");
  const rounds: T[][] = [];
  let previous: ReturnType<typeof repeatedFailures> | undefined;
  for (let iteration = 1; ; iteration++) {
    const checks = await attempt(iteration);
    if (!checks.length || new Set(checks.map(check => check.id)).size !== checks.length) throw new Error("Parity requires nonempty, unique check IDs.");
    rounds.push(checks);
    const failures = checks.filter(check => !check.passed).map(check => check.id);
    previous = repeatedFailures(failures, previous);
    const next = await iterationDecision({ passed: failures.length === 0, iteration, maxIterations: maxAttempts,
      repeatedRounds: previous.rounds, stagnationWindow });
    if (next !== "retry") return { status: next, rounds };
  }
}
