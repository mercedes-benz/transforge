// Tokenizes and outlines C# source for the legacy inventory.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0

/** Describes a C# token; string tokens carry their decoded value in `text`. */
export type CsToken = { kind: "id" | "str" | "char" | "num" | "punct"; text: string; line: number };
export type CsAttr = { name: string; line: number; args: CsToken[][] };
export type CsParam = { type: string; name: string };
export type CsMethod = { name: string; line: number; attrs: CsAttr[]; mods: string[]; returns: string; params: CsParam[]; body: [number, number] };
export type CsProp = { name: string; line: number; attrs: CsAttr[]; type: string };
export type CsType = { kind: string; name: string; ns: string; qualified: string; line: number; attrs: CsAttr[]; mods: string[];
  bases: string[]; methods: CsMethod[]; props: CsProp[]; fields: CsProp[]; ctors: CsParam[][] };
export type CsUsing = { name: string; line: number };
export type CsFile = { tokens: CsToken[]; pair: number[]; types: CsType[]; usings: CsUsing[] };

const multi = new Set(["=>", "==", "!=", "<=", ">=", "+=", "-=", "::", "&&", "||", "??", "++", "--"]);
const identifier = /@?[\p{L}_][\p{L}\p{N}_]*/uy;
const escapes: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0" };
const modifiers = new Set(["public", "private", "protected", "internal", "static", "abstract", "sealed", "partial", "virtual",
  "override", "async", "new", "extern", "readonly", "unsafe", "const", "volatile", "required"]);
const maxDepth = 48;
const count = (text: string) => { let n = 0; for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) n++; return n; };

/** Tokenizes C# source; comments and preprocessor lines are dropped while line numbers stay exact. */
export function csTokens(text: string) {
  const tokens: CsToken[] = [], pair: number[] = [], stack: number[] = [];
  let line = 1, i = 0;
  const add = (kind: CsToken["kind"], value: string, at = line) => {
    const index = tokens.push({ kind, text: value, line: at }) - 1;
    if (kind === "punct" && "([{".includes(value)) stack.push(index);
    else if (kind === "punct" && ")]}".includes(value) && stack.length) {
      const open = stack.pop()!;
      pair[open] = index; pair[index] = open;
    }
  };
  while (i < text.length) {
    const c = text[i]!;
    if (c === "\n") { line++; i++; continue; }
    if (c <= " ") { i++; continue; }
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2), stop = close < 0 ? text.length : close + 2;
      line += count(text.slice(i, stop)); i = stop; continue;
    }
    if (c === "#" && !text.slice(text.lastIndexOf("\n", i - 1) + 1, i).trim()) { while (i < text.length && text[i] !== "\n") i++; continue; }
    let j = i, verbatim = false;
    while (text[j] === "$" || text[j] === "@") { verbatim ||= text[j] === "@"; j++; }
    if (text[j] === '"') {
      const start = line;
      let value: string, stop: number;
      if (text.startsWith('"""', j)) {
        let quotes = 0;
        while (text[j + quotes] === '"') quotes++;
        const close = text.indexOf('"'.repeat(quotes), j + quotes);
        stop = close < 0 ? text.length : close + quotes;
        value = text.slice(j + quotes, close < 0 ? text.length : close);
      } else if (verbatim) {
        let k = j + 1;
        for (; k < text.length; k++) if (text[k] === '"') { if (text[k + 1] === '"') k++; else break; }
        value = text.slice(j + 1, k).replaceAll('""', '"'); stop = k + 1;
      } else {
        let k = j + 1;
        for (; k < text.length && text[k] !== '"' && text[k] !== "\n"; k++) if (text[k] === "\\") k++;
        value = text.slice(j + 1, k).replace(/\\(.)/g, (_, ch: string) => escapes[ch] ?? ch); stop = k + 1;
      }
      add("str", value, start);
      line += count(text.slice(i, stop)); i = stop; continue;
    }
    if (c === "'") {
      const match = /^'(?:\\.[^']{0,8}|[^'\\\n])'/.exec(text.slice(i, i + 12));
      if (match) { add("char", match[0].slice(1, -1)); i += match[0].length; continue; }
    }
    identifier.lastIndex = i;
    const word = identifier.exec(text);
    if (word) { add("id", word[0].replace(/^@/, "")); i += word[0].length; continue; }
    if (c >= "0" && c <= "9") {
      let k = i + 1;
      while (k < text.length && /[\w.]/.test(text[k]!)) k++;
      add("num", text.slice(i, k)); i = k; continue;
    }
    const two = text.slice(i, i + 2);
    if (multi.has(two)) { add("punct", two); i += 2; } else { add("punct", c); i++; }
  }
  return { tokens, pair };
}

/** Returns the last segment of a type name without generics, nullable marks or array brackets. */
export const csSimpleName = (type: string) => type.replace(/<.*>/s, "").replace(/[?[\]\s]/g, "").split(".").at(-1) ?? "";

/** Returns string literals in order with adjacent `"a" + "b"` concatenations merged. */
export function csStrings(tokens: readonly CsToken[]) {
  const out: { value: string; line: number }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.kind !== "str") continue;
    const entry = { value: tokens[i]!.text, line: tokens[i]!.line };
    while (tokens[i + 1]?.text === "+" && tokens[i + 2]?.kind === "str") { entry.value += tokens[i + 2]!.text; i += 2; }
    out.push(entry);
  }
  return out;
}

/** Finds an attribute by name (without the Attribute suffix). */
export const csAttr = (attrs: readonly CsAttr[], ...names: string[]) => attrs.find(attr => names.includes(attr.name));
/** Returns a positional string argument of an attribute. */
export const csAttrString = (attr: CsAttr | undefined, index = 0) => {
  const arg = attr?.args.filter(tokens => tokens[1]?.text !== "=")[index];
  return arg?.length === 1 && arg[0]!.kind === "str" ? arg[0]!.text : undefined;
};
/** Returns a named argument (`Name = "x"` or `Name = Value`) of an attribute. */
export const csAttrNamed = (attr: CsAttr | undefined, key: string) => {
  const arg = attr?.args.find(tokens => tokens[0]?.text === key && tokens[1]?.text === "=");
  return arg?.at(-1)?.text;
};

/** Outlines namespaces, types, attributes, methods and properties of a C# file. */
export function csOutline(text: string): CsFile {
  const { tokens, pair } = csTokens(text);
  const types: CsType[] = [], usings: CsUsing[] = [];
  const close = (i: number) => pair[i] ?? tokens.length;
  const is = (i: number, value: string) => tokens[i]?.kind === "punct" && tokens[i]!.text === value;
  const skip = (i: number, to: number) => {
    for (let j = i; j < to; j++) {
      if (is(j, "{") || is(j, "(") || is(j, "[")) { if (is(j, "{")) return close(j) + 1; j = close(j); }
      else if (is(j, ";")) return j + 1;
    }
    return to;
  };
  const semicolon = (i: number, to: number) => {
    for (let j = i; j < to; j++) { if (is(j, ";")) return j; if (is(j, "{") || is(j, "(") || is(j, "[")) j = close(j); }
    return to;
  };
  const splitTop = (from: number, to: number) => {
    const parts: CsToken[][] = [[]];
    let angle = 0;
    for (let j = from; j < to; j++) {
      const token = tokens[j]!;
      if (token.kind === "punct" && "([{".includes(token.text)) { parts.at(-1)!.push(...tokens.slice(j, close(j) + 1)); j = close(j); continue; }
      if (is(j, "<")) angle++; else if (is(j, ">")) angle = Math.max(0, angle - 1);
      if (is(j, ",") && !angle) parts.push([]); else parts.at(-1)!.push(token);
    }
    return parts.filter(part => part.length);
  };
  const attributes = (from: number, to: number) => splitTop(from, to).map(part => {
    const body = part[1]?.text === ":" && part[1].kind === "punct" ? part.slice(2) : part;
    const open = body.findIndex(token => token.text === "(");
    const name = body.slice(0, open < 0 ? body.length : open).filter(token => token.kind === "id").at(-1)?.text ?? "";
    const args = open < 0 ? [] : splitTopTokens(body.slice(open + 1, -1));
    return { name: name.replace(/Attribute$/, ""), line: body[0]?.line ?? 0, args };
  });
  const splitTopTokens = (list: CsToken[]) => {
    const parts: CsToken[][] = [[]];
    let depth = 0;
    for (const token of list) {
      if (token.kind === "punct" && "([{".includes(token.text)) depth++;
      if (token.kind === "punct" && ")]}".includes(token.text)) depth--;
      if (token.text === "," && token.kind === "punct" && !depth) parts.push([]); else parts.at(-1)!.push(token);
    }
    return parts.filter(part => part.length);
  };
  const parameters = (from: number, to: number): CsParam[] => splitTop(from, to).flatMap(part => {
    let list = part;
    while (list[0]?.text === "[") list = list.slice(list.findIndex(token => token.text === "]") + 1);
    list = list.filter(token => !["ref", "out", "in", "params", "this"].includes(token.text));
    const equals = list.findIndex(token => token.text === "=" && token.kind === "punct");
    if (equals >= 0) list = list.slice(0, equals);
    const last = list.at(-1);
    return last?.kind === "id" && list.length > 1 ? [{ type: list.slice(0, -1).map(token => token.text).join(""), name: last.text }] : [];
  });
  const lastName = (from: number, to: number) => {
    let j = to - 1;
    if (is(j, ">")) { let depth = 0; for (; j >= from; j--) { if (is(j, ">")) depth++; if (is(j, "<") && !--depth) { j--; break; } } }
    return tokens[j]?.kind === "id" && j >= from ? j : -1;
  };
  function member(i: number, to: number, current: CsType | undefined, attrs: CsAttr[], mods: string[]) {
    let j = i, stop = "";
    for (; j < to; j++) {
      if (is(j, "[")) { j = close(j); continue; }
      const token = tokens[j]!;
      if (token.kind === "punct" && ["(", "{", "=", ";", "=>"].includes(token.text)) { stop = token.text; break; }
    }
    const at = stop ? lastName(i, j) : -1;
    if (at < 0) return stop === "(" || stop === "{" ? skip(j, to) : Math.max(skip(j, to), i + 1);
    const name = tokens[at]!, type = tokens.slice(i, at).map(token => token.text).join("");
    if (stop === "(") {
      const params = parameters(j + 1, close(j));
      let k = close(j) + 1;
      while (k < to && !is(k, "{") && !is(k, "=>") && !is(k, ";")) k = is(k, "(") || is(k, "[") ? close(k) + 1 : k + 1;
      const last = is(k, "{") ? close(k) : semicolon(k, to);
      if (current && name.text !== current.name) current.methods.push({ name: name.text, line: name.line, attrs, mods, returns: type, params, body: [k, last] });
      else current?.ctors.push(params);
      return last + 1;
    }
    if (stop === "{") {
      current?.props.push({ name: name.text, line: name.line, attrs, type });
      const k = close(j) + 1;
      return is(k, "=") ? semicolon(k, to) + 1 : k;
    }
    if (stop === "=>") current?.props.push({ name: name.text, line: name.line, attrs, type });
    else if (stop === "=" || stop === ";") current?.fields.push({ name: name.text, line: name.line, attrs, type });
    return semicolon(j, to) + 1;
  }
  function declaration(i: number, to: number, ns: string, attrs: CsAttr[], mods: string[], depth: number) {
    const name = tokens[i + 1]!;
    let j = i + 2;
    if (is(j, "<")) { let angle = 0; for (; j < to; j++) { if (is(j, "<")) angle++; if (is(j, ">") && !--angle) { j++; break; } } }
    const primary = is(j, "(") ? parameters(j + 1, close(j)) : undefined;
    if (is(j, "(")) j = close(j) + 1;
    const bases: string[] = [];
    if (is(j, ":")) {
      let k = j + 1;
      while (k < to && !is(k, "{") && !is(k, ";") && tokens[k]!.text !== "where") k = is(k, "(") ? close(k) + 1 : k + 1;
      for (const part of splitTop(j + 1, k)) bases.push(csSimpleName(part.map(token => token.text).join("")));
      j = k;
    }
    while (j < to && !is(j, "{") && !is(j, ";")) j++;
    const current: CsType = { kind: tokens[i]!.text, name: name.text, ns, qualified: ns ? `${ns}.${name.text}` : name.text, line: name.line,
      attrs, mods, bases, methods: [], props: [], fields: [], ctors: primary ? [primary] : [] };
    types.push(current);
    if (!is(j, "{")) return j + 1;
    walk(j + 1, close(j), ns, current, depth + 1);
    return close(j) + 1;
  }
  function walk(from: number, to: number, ns: string, current: CsType | undefined, depth: number) {
    let attrs: CsAttr[] = [], mods: string[] = [], i = from;
    while (i < to) {
      const token = tokens[i]!;
      const reset = () => { attrs = []; mods = []; };
      if (token.kind === "id" && token.text === "using" && !current && !is(i + 1, "(")) {
        const end = semicolon(i, to), parts = tokens.slice(i + 1, end).filter(item => !["static", "global"].includes(item.text));
        const target = parts.findIndex(item => item.text === "=");
        const name = parts.slice(target + 1).map(item => item.text).join("");
        if (name) usings.push({ name, line: token.line });
        i = end + 1; continue;
      }
      if (token.kind === "id" && token.text === "global" && tokens[i + 1]?.text === "using") { i++; continue; }
      if (is(i, "[")) { attrs.push(...attributes(i + 1, close(i))); i = close(i) + 1; continue; }
      if (token.kind === "id" && modifiers.has(token.text)) { mods.push(token.text); i++; continue; }
      if (token.kind === "id" && token.text === "namespace") {
        let j = i + 1, name = "";
        while (j < to && !is(j, "{") && !is(j, ";")) name += tokens[j++]!.text;
        const joined = ns ? `${ns}.${name}` : name;
        if (is(j, "{")) { if (depth < maxDepth) walk(j + 1, close(j), joined, current, depth + 1); i = close(j) + 1; }
        else { ns = joined; i = j + 1; }
        reset(); continue;
      }
      if (token.kind === "id" && token.text === "record" && ["class", "struct"].includes(tokens[i + 1]?.text ?? "")) { i++; continue; }
      if (token.kind === "id" && ["class", "interface", "struct", "record"].includes(token.text) && tokens[i + 1]?.kind === "id") {
        i = depth < maxDepth ? declaration(i, to, ns, attrs, mods, depth) : skip(i, to);
        reset(); continue;
      }
      i = current ? member(i, to, current, attrs, mods) : Math.max(skip(i, to), i + 1);
      reset();
    }
  }
  walk(0, tokens.length, "", undefined, 0);
  return { tokens, pair, types, usings };
}
