// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

const lexeme = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|#(?!\[)[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\$?[A-Za-z_][\w]*|\d+|::|->|[^\s]/g;

export type PhpToken = { text: string; line: number };

export function phpTokens(text: string): PhpToken[] {
  let line = 1, offset = 0;
  const count = (value: string) => value.split("\n").length - 1;
  return [...text.matchAll(lexeme)].flatMap(match => {
    const value = match[0];
    line += count(text.slice(offset, match.index));
    const at = line;
    line += count(value);
    offset = match.index + value.length;
    return /^(?:\/\/|\/\*|#(?!\[))/.test(value) ? [] : [{ text: value, line: at }];
  });
}

export function phpLiteral(token: PhpToken | undefined) {
  const match = /^(['"])([^'"\\$\r\n]*)\1$/.exec(token?.text ?? "");
  return match?.[2];
}

export function phpEnd(tokens: readonly PhpToken[], start: number) {
  const delimiters: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  for (let i = start; i < tokens.length; i++) {
    const value = tokens[i]!.text;
    if (Object.hasOwn(delimiters, value)) stack.push(delimiters[value]!);
    else if ([")", "]", "}"].includes(value)) {
      if (value !== stack.pop()) return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
}

export function phpAt(tokens: readonly PhpToken[], start: number, ...values: string[]) {
  return values.every((value, i) => tokens[start + i]?.text === value);
}

export function phpArgs(tokens: readonly PhpToken[], start: number) {
  const end = phpEnd(tokens, start);
  if (end < 0) return [];
  const args: PhpToken[][] = [];
  for (let i = start + 1, first = i; i <= end; i++) {
    if (i === end || phpAt(tokens, i, ",")) {
      if (i > first) args.push(tokens.slice(first, i));
      first = i + 1;
    } else if (["(", "[", "{"].includes(tokens[i]!.text)) i = phpEnd(tokens, i);
  }
  return args;
}
