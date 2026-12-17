// Describes the API client shape the TypeScript wiring gate accepts.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

/** Returns the client body the gate accepts: await the slashless route, throw on !ok, return the parsed body. */
export function apiClientShape(exportName: string, route: string) {
  return `export async function ${exportName}(/* keep the existing parameters */): Promise<unknown> { ` +
    `const response = await fetch("${route.replace(/^\//, "")}"); ` +
    "if (!response.ok) { throw new Error(`Request failed with status ${response.status}`); } return response.json(); }";
}

/** Explains how to rewrite a client the gate rejected. */
export const apiClientHint = (file: string, exportName: string, route: string) =>
  ` Rewrite ${exportName} in ${file} as: ${apiClientShape(exportName, route)} Use the same route without a leading slash, ` +
  "append any query as a template literal such as `route?key=${value}`, and add no .then chains, try/catch or fallback data.";
