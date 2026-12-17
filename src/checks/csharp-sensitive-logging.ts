// Detects C# logging calls that expose session identifiers, credentials or request parameter values.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { csOutline, type CsToken } from "../../modules/legacy-inventory/csharp-source.ts";

type Category = "session identifier" | "credential" | "request parameter value";
const logCall = /^Log(?:Trace|Debug|Information|Warning|Error|Critical)?$/;
const credential = /password|secret|token|apikey/i;

function categories(args: readonly CsToken[]) {
  const found = new Set<Category>();
  args.forEach((token, i) => {
    const next = args[i + 1]?.text, after = args[i + 2]?.text;
    if (token.text === "SessionId" || (token.text === "Session" && next === "." && after === "Id") ||
        (token.text === "HttpContext" && next === "." && after === "Session")) found.add("session identifier");
    if ((token.kind === "id" && credential.test(token.text)) || token.text === "Authorization" ||
        (token.kind === "str" && /^authorization$/i.test(token.text))) found.add("credential");
    if (token.text === "Request" && next === "." && ["Query", "Form", "Headers"].includes(after ?? "") && args[i + 3]?.text === "[") found.add("request parameter value");
  });
  return [...found];
}

/** Scans C# sources; indexes refer to the input order. */
export async function scanCSharpSensitiveLogging(sources: readonly string[]) {
  return sources.flatMap((source, index) => {
    const { tokens, pair } = csOutline(source);
    return tokens.flatMap((token, i) => {
      const call = token.kind === "id" && tokens[i + 1]?.text === "(" && tokens[i - 1]?.text === "." &&
        (logCall.test(token.text) || (["Write", "WriteLine"].includes(token.text) && tokens[i - 2]?.text === "Console"));
      const end = pair[i + 1];
      return call && end !== undefined ? categories(tokens.slice(i + 2, end)).map(category => ({ index, line: token.line, category })) : [];
    });
  });
}
