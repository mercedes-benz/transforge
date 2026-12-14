// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { phpArgs, phpAt, phpEnd, phpLiteral, phpTokens, type PhpToken } from "./php-source.ts";

export const laravelMigration = (file: string) => /(?:^|\/)database\/migrations\/[^/]+\.php$/.test(file);
export const laravelView = (file: string) => /(?:^|\/)resources\/views\/.*\.blade\.php$/.test(file);
export const laravelRoutes = (file: string) => /(?:^|\/)routes\/[^/]+\.php$/.test(file);
export const upperIdentifier = (value?: string) => value && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value) ? value.toUpperCase() : undefined;

export function phpMethod(tokens: readonly PhpToken[], method: string) {
  const start = tokens.findIndex((_, i) => phpAt(tokens, i, "function", method, "("));
  if (start === -1) return;
  const first = phpEnd(tokens, start + 2) + 1;
  if (!first) return;
  for (let i = first; i < tokens.length; i++) {
    if (phpAt(tokens, i, ";") || phpAt(tokens, i, "function")) break;
    if (phpAt(tokens, i, "{")) {
      const end = phpEnd(tokens, i);
      return end > i ? tokens.slice(i + 1, end) : undefined;
    }
  }
}

export function schemaCalls(tokens: readonly PhpToken[]) {
  return tokens.flatMap((token, i) => {
    if (!phpAt(tokens, i, "Schema", "::") || !phpAt(tokens, i + 3, "(")) return [];
    return [{ name: tokens[i + 2]!.text, line: token.line, args: phpArgs(tokens, i + 3) }];
  });
}

export function routeCalls(text: string) {
  const output: { method: string; path: string; handler?: PhpToken[]; view?: string; line: number }[] = [];
  const join = (a: string, b: string) => "/" + [a, b].map(s => s.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
  const walk = (tokens: readonly PhpToken[], prefix: string, depth: number) => {
    if (depth > 16) return;
    for (let i = 0; i < tokens.length; i++) {
      if (!phpAt(tokens, i, "Route", "::") || !phpAt(tokens, i + 3, "(")) continue;
      let call = i + 2, base: string | undefined = prefix;
      for (let chain = 0; chain < 32 && phpAt(tokens, call + 1, "("); chain++) {
        const name = tokens[call]!.text;
        const end = phpEnd(tokens, call + 1);
        if (end < 0) break;
        const [first, handler] = phpArgs(tokens, call + 1);
        const literal = first?.length === 1 ? phpLiteral(first[0]) : undefined;
        if (name === "prefix") base = base !== undefined && literal !== undefined ? join(base, literal) : undefined;
        if (name === "group" && base !== undefined && first?.[0]?.text === "function") {
          const block = first.findIndex(token => token.text === "{");
          const close = block < 0 ? -1 : phpEnd(first, block);
          if (close > block) walk(first.slice(block + 1, close), base, depth + 1);
        }
        if (base !== undefined && literal !== undefined && ["get", "post", "put", "patch", "delete", "view"].includes(name)) {
          output.push({ method: name === "view" ? "GET" : name.toUpperCase(), path: join(base, literal),
            handler: name === "view" ? undefined : handler, view: name === "view" ? phpLiteral(handler?.[0]) : undefined,
            line: tokens[i]!.line });
        }
        i = end;
        if (!phpAt(tokens, end + 1, "->")) break;
        call = end + 2;
      }
    }
  };
  walk(phpTokens(text), "", 0);
  return output;
}

export function literalViews(tokens: readonly PhpToken[]) {
  return tokens.flatMap((token, i) => {
    const literal = phpLiteral(tokens[i + 2]);
    return literal && token.text === "view" && phpAt(tokens, i + 1, "(") && !["->", "::"].includes(tokens[i - 1]?.text ?? "")
      && [",", ")"].includes(tokens[i + 3]?.text ?? "") ? [literal] : [];
  });
}
