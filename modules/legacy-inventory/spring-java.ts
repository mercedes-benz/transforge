// Parses the Java declarations that a Spring MVC inventory needs: annotations, fields, methods and string returns.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export type Annotation = { name: string; args: string; line: number };
export type JavaMethod = { name: string; arity: number; annotations: Annotation[]; params: string; body: string; line: number; returns: string };
export type JavaField = { name: string; type: string; isStatic: boolean; annotations: Annotation[]; init: string; line: number };
export type JavaClass = { name: string; pkg: string; file: string; kind: string; annotations: Annotation[]; superName?: string;
  interfaces: string[]; typeArgs: string[]; fields: JavaField[]; methods: JavaMethod[]; line: number };

const comments = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;
/** Blanks comments while keeping offsets, and leaves string literals intact. */
export const stripJava = (text: string) => text.replace(comments, token => token.startsWith("/") ? token.replace(/[^\r\n]/g, " ") : token);
const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

function closing(text: string, open: number, left: string, right: string) {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (char === '"' || char === "'") { index = skipString(text, index); continue; }
    if (char === left) depth++;
    else if (char === right && --depth === 0) return index;
  }
  return text.length - 1;
}
function skipString(text: string, start: number) {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === "\\") index++;
    else if (text[index] === text[start]) return index;
  }
  return text.length;
}

export function splitTop(text: string, separator = ",") {
  const parts: string[] = [];
  let depth = 0, last = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (char === '"' || char === "'") index = skipString(text, index);
    else if ("(<[{".includes(char)) depth++;
    else if (")>]}".includes(char) && !(char === ">" && text[index - 1] === "-")) depth--;
    else if (char === separator && depth === 0) { parts.push(text.slice(last, index).trim()); last = index + 1; }
  }
  const rest = text.slice(last).trim();
  return rest ? [...parts, rest] : parts;
}

function annotationAt(header: string, index: number, base: number, text: string) {
  const match = /^@([\w.]+)/.exec(header.slice(index));
  if (!match) return;
  let end = index + match[0].length;
  let args = "";
  const open = /^\s*\(/.exec(header.slice(end));
  if (open) {
    const start = end + open[0].length - 1;
    const stop = closing(header, start, "(", ")");
    args = header.slice(start + 1, stop);
    end = stop + 1;
  }
  return { annotation: { name: match[1]!.split(".").at(-1)!, args, line: lineAt(text, base + index) }, end };
}

/** Extracts the annotations of a declaration header (leading ones and those among modifiers) and returns the remaining text. */
export function annotationsOf(header: string, base: number, text: string) {
  const found: Annotation[] = [];
  let rest = "";
  let index = 0;
  while (index < header.length) {
    if (header[index] === "@") {
      const item = annotationAt(header, index, base, text);
      if (item) { found.push(item.annotation); index = item.end; continue; }
    }
    if (header[index] === "(") { rest += header.slice(index); break; }
    rest += header[index]!;
    index++;
  }
  return { annotations: found, rest: rest.replace(/\s+/g, " ").trim() };
}

/** Returns every string literal argument of an annotation, for `value`, `path` or a bare argument. */
export function annotationStrings(args: string, ...keys: string[]) {
  const named = splitTop(args).map(part => /^(\w+)\s*=\s*([\s\S]*)$/.exec(part)).map(match => match ? [match[1]!, match[2]!] as const : undefined);
  const parts = splitTop(args);
  const values = parts.flatMap((part, index) => {
    const item = named[index];
    return !item ? [part] : keys.includes(item[0]) ? [item[1]] : [];
  });
  return values.flatMap(value => [...value.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(match => match[1]!));
}

/** Returns the value of a named annotation argument. */
export const annotationValue = (args: string, key: string) =>
  splitTop(args).map(part => /^(\w+)\s*=\s*([\s\S]*)$/.exec(part)).find(match => match?.[1] === key)?.[2]?.trim();

function parseBody(text: string, from: number, to: number, file: string, cls: JavaClass) {
  let boundary = from, parens = 0;
  for (let index = from; index < to; index++) {
    const char = text[index]!;
    if (char === '"' || char === "'") { index = skipString(text, index); continue; }
    if (char === "(") parens++;
    else if (char === ")") parens--;
    if (parens > 0 || (char !== "{" && char !== ";" && char !== "}")) continue;
    if (char === "}") { boundary = index + 1; continue; }
    const raw = text.slice(boundary, index);
    const { annotations, rest } = annotationsOf(raw, boundary, text);
    const line = lineAt(text, boundary + raw.search(/\S|$/));
    if (char === "{") {
      const stop = closing(text, index, "{", "}");
      const prefix = rest.includes("(") ? rest.slice(0, rest.indexOf("(")) : rest;
      const signature = /^(?:[\w\s<>[\],.?]*?\s)?([\w$]+)\s*\(([\s\S]*)\)\s*(?:throws [\w\s,.]+)?$/.exec(rest);
      if (signature && !prefix.includes("=") && !/\b(?:class|interface|enum|record|new)\b/.test(prefix)) {
        const params = signature[2]!;
        const before = prefix.slice(0, prefix.lastIndexOf(signature[1]!)).trim();
        cls.methods.push({ name: signature[1]!, arity: splitTop(params).length, annotations, params, body: text.slice(index + 1, stop), line,
          returns: before.split(/\s+/).filter(word => !/^(?:public|protected|private|static|final|abstract|synchronized|default)$/.test(word)).join(" ") });
      } else if (prefix.includes("=")) { index = stop; continue; }
      index = stop;
      boundary = index + 1;
      continue;
    }
    const call = /^(?:[\w\s<>[\],.?]*?\s)?([\w$]+)\s*\(([\s\S]*)\)\s*(?:throws [\w\s,.]+)?$/.exec(rest);
    if (call && !(rest.includes("(") ? rest.slice(0, rest.indexOf("(")) : rest).includes("=")) {
      const before = rest.slice(0, rest.indexOf("(")).replace(new RegExp(`${call[1]!}$`), "").trim();
      cls.methods.push({ name: call[1]!, arity: splitTop(call[2]!).length, annotations, params: call[2]!, body: "", line,
        returns: before.split(/\s+/).filter(word => !/^(?:public|protected|private|static|final|abstract|default)$/.test(word)).join(" ") });
    } else {
      const field = /^((?:[\w$]+\s+)*?)([\w$.<>[\],? ]+?)\s+([\w$]+)\s*(?:=\s*([\s\S]*))?$/.exec(rest);
      if (field) {
        const words = field[2]!.trim().split(/\s+/);
        const type = words.filter(word => !/^(?:public|protected|private|static|final|transient|volatile)$/.test(word)).join(" ");
        cls.fields.push({ name: field[3]!, type, isStatic: words.includes("static"), annotations, init: field[4] ?? "", line });
      }
    }
    boundary = index + 1;
  }
  void file;
}

/** Parses top-level and nested class declarations of one Java source. */
export function parseJava(file: string, source: string): JavaClass[] {
  const text = stripJava(source);
  const pkg = /\bpackage\s+([\w.]+)\s*;/.exec(text)?.[1] ?? "";
  const classes: JavaClass[] = [];
  const declaration = /(?:^|[\s;}])((?:@[\w.]+(?:\([^)]*\))?\s+|(?:public|protected|private|static|final|abstract|sealed)\s+)*)(class|interface|enum|record)\s+([\w$]+)\s*(<[^{]*?>)?([^{;]*)\{/g;
  for (const match of text.matchAll(declaration)) {
    const start = match.index + match[0].length - 1;
    const stop = closing(text, start, "{", "}");
    const head = match[5] ?? "";
    const { annotations } = annotationsOf(match[1] ?? "", match.index, text);
    const extend = /\bextends\s+([\w.]+)\s*(<[^>]*>)?/.exec(head);
    const implement = /\bimplements\s+([^{]+)/.exec(head)?.[1];
    const interfaces = (match[2] === "interface" ? (/\bextends\s+(.+)$/.exec(head)?.[1] ?? "") : implement ?? "");
    const cls: JavaClass = { name: match[3]!, pkg, file, kind: match[2]!, annotations, line: lineAt(text, match.index + match[0].search(/\S/)),
      superName: match[2] === "interface" ? undefined : extend?.[1]?.split(".").at(-1),
      interfaces: splitTop(interfaces).map(item => item.replace(/<[\s\S]*$/, "").split(".").at(-1)!.trim()).filter(Boolean),
      typeArgs: splitTop(match[2] === "interface" ? (/\bextends\s+[\w.]+\s*<(.*)>/.exec(head)?.[1] ?? "") : (extend?.[2]?.slice(1, -1) ?? "")).map(arg => arg.trim()),
      fields: [], methods: [] };
    parseBody(text, start + 1, stop, file, cls);
    classes.push(cls);
  }
  return classes;
}

/** Resolves a returned string expression to its literal pieces; non-literal terms become `{}`. */
export function literalExpression(expression: string, constants: ReadonlyMap<string, string>) {
  const terms = splitTop(expression.trim(), "+");
  if (!terms.length) return;
  const pieces = terms.map(term => {
    const literal = /^"((?:\\.|[^"\\])*)"$/.exec(term);
    if (literal) return literal[1]!;
    if (/^[A-Z_][A-Z0-9_]*$/.test(term) && constants.has(term)) return constants.get(term)!;
    return "{}";
  });
  return pieces.join("");
}

/** Collects constant string fields of a class. */
export const stringConstants = (cls: JavaClass) => new Map(cls.fields.flatMap(field => {
  const literal = /^"((?:\\.|[^"\\])*)"$/.exec(field.init.trim());
  return literal ? [[field.name, literal[1]!] as const] : [];
}));
