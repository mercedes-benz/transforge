// Reports security and checkout-completeness findings in .NET Framework sources without echoing secret values.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { csAttr, type CsFile, type CsToken } from "./csharp-source.ts";
import type { ActionInfo } from "./dotnet-actions.ts";
import { xmlElements } from "./dotnet-xml.ts";

/** Describes one discovery finding; messages never contain matched values. */
export type InventoryDiagnostic = { rule: string; severity: "blocking" | "high" | "medium" | "low"; path: string; line: number; message: string };
type Input = { sources: readonly { path: string; text: string }[]; cs: ReadonlyMap<string, CsFile>; actions: readonly ActionInfo[];
  tracked: readonly string[]; submodules: readonly { path: string; initialized: boolean }[] };

const placeholder = /^(?:|\$\{[^}]*\}|\$\([^)]*\)|#\{[^}]*\}#|__[^_].*__|\{\{[^}]*\}\}|\{[^{}]*\}|%[^%]+%)$/;
const secretName = /(?:password|passwd|pwd|secret|api_?key|token)/i;
const notSecret = /(?:Name|Header|Type|Url|Uri|Endpoint|Path|Format|Claim|Label|Text|Prefix)$/;
const hex = /^[0-9a-f]{16,}$/i;
const isLiteral = (value: string) => !placeholder.test(value.trim());
const commentless = (text: string) => text.replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\n]/g, " "));

function tlsDisabled(tokens: readonly CsToken[], pair: readonly number[], at: number) {
  let end = at;
  while (end < tokens.length && tokens[end]!.text !== ";") end = ["(", "{", "["].includes(tokens[end]!.text) && pair[end] ? pair[end]! + 1 : end + 1;
  const statement = tokens.slice(at, end).map(token => token.text);
  return statement.some((text, i) => (text === "=>" && statement[i + 1] === "true") || (text === "return" && statement[i + 1] === "true")) ||
    statement.includes("DangerousAcceptAnyServerCertificateValidator");
}

function globalAuthorize({ cs }: Pick<Input, "cs">) {
  return [...cs.values()].some(({ tokens, pair }) => tokens.some((token, i) => {
    if (token.text !== "Add" || tokens[i + 1]?.text !== "(" || tokens[i - 1]?.text !== "." || !/filters$/i.test(tokens[i - 2]?.text ?? "")) return false;
    return tokens.slice(i + 2, pair[i + 1] ?? i).some(arg => arg.text === "AuthorizeAttribute");
  }));
}

/** Returns sorted discovery findings for the read sources and checkout state. */
export function dotnetDiagnostics({ sources, cs, actions, tracked, submodules }: Input) {
  const found: InventoryDiagnostic[] = [];
  const add = (rule: string, severity: InventoryDiagnostic["severity"], file: string, line: number, message: string) =>
    found.push({ rule, severity, path: file, line, message });
  for (const { path: file, text } of sources) {
    if (/\.(?:config|xml)$/i.test(file)) {
      const plain = commentless(text);
      for (const element of xmlElements(plain)) {
        const key = element.attrs.key ?? "";
        if (element.name === "add" && secretName.test(key) && element.attrs.value !== undefined && isLiteral(element.attrs.value))
          add("hardcoded-secret", "high", file, element.line, `Setting "${key}" holds a literal secret value.`);
        for (const [name, value] of Object.entries(element.attrs)) {
          if (/\b(?:Password|Pwd)\s*=\s*[^;]*/i.test(value)) {
            const password = /\b(?:Password|Pwd)\s*=\s*([^;]*)/i.exec(value)![1]!;
            if (isLiteral(password)) add("hardcoded-secret", "high", file, element.line, `Attribute "${name}" embeds a literal password.`);
          }
          if (element.name === "machineKey" && /^(?:validationKey|decryptionKey)$/.test(name) && hex.test(value))
            add("hardcoded-secret", "high", file, element.line, `machineKey declares a literal ${name}.`);
          if (/^certificateValidationMode$/i.test(name) && /^none$/i.test(value))
            add("tls-validation-disabled", "high", file, element.line, "Certificate validation mode is None.");
        }
        if (element.name === "compilation" && /^true$/i.test(element.attrs.debug ?? ""))
          add("debug-compilation", "low", file, element.line, "Compilation runs in debug mode.");
        if (element.name === "customErrors" && /^off$/i.test(element.attrs.mode ?? ""))
          add("custom-errors-off", "medium", file, element.line, "Custom errors are turned off.");
      }
    } else if (file.toLowerCase().endsWith(".sln")) {
      const dir = path.posix.dirname(file), known = new Set(tracked.map(item => item.toLowerCase()));
      for (const [index, row] of text.split("\n").entries()) {
        const project = /^Project\("[^"]*"\)\s*=\s*"[^"]*",\s*"([^"]+\.[A-Za-z]+proj)"/.exec(row)?.[1];
        const resolved = project && path.posix.normalize(path.posix.join(dir, project.replaceAll("\\", "/")));
        if (resolved && !known.has(resolved.toLowerCase()))
          add("missing-project", "high", file, index + 1, `Solution references untracked project ${resolved}.`);
      }
    }
  }
  for (const [file, { tokens, pair }] of cs) {
    tokens.forEach((token, i) => {
      const next = tokens[i + 1]?.text;
      if (token.kind === "id" && /^ServerCertificate(?:Custom)?ValidationCallback$/.test(token.text) && (next === "=" || next === "+=") &&
          tlsDisabled(tokens, pair, i + 2)) add("tls-validation-disabled", "high", file, token.line, "Server certificate validation always succeeds.");
      if (token.text === "SecurityProtocolType" && tokens[i + 1]?.text === "." && /^(?:Ssl3|Tls|Tls11)$/.test(tokens[i + 2]?.text ?? ""))
        add("weak-tls-protocol", "medium", file, token.line, `Weak protocol ${tokens[i + 2]!.text} is enabled.`);
      if (token.kind === "id" && secretName.test(token.text) && !notSecret.test(token.text) && next === "=" && tokens[i + 2]?.kind === "str" &&
          [";", ","].includes(tokens[i + 3]?.text ?? "") && isLiteral(tokens[i + 2]!.text))
        add("hardcoded-secret", "high", file, token.line, `"${token.text}" is assigned a literal secret.`);
      if (token.kind === "str" && /\b(?:Password|Pwd)\s*=\s*([^;]*)/i.test(token.text) && isLiteral(/\b(?:Password|Pwd)\s*=\s*([^;]*)/i.exec(token.text)![1]!))
        add("hardcoded-secret", "high", file, token.line, "Connection string embeds a literal password.");
    });
  }
  if (!globalAuthorize({ cs })) for (const action of actions) {
    if (action.kind === "wcf" || action.method.attrs.some(attr => attr.name === "AllowAnonymous" || attr.name === "Authorize")) continue;
    if (!action.chain.some(type => csAttr(type.attrs, "Authorize")))
      add("missing-authorize", "medium", action.file, action.line, `Action ${action.type.name}.${action.method.name} has no [Authorize] coverage.`);
  }
  for (const { path: file, text } of sources.filter(source => source.path === ".gitmodules"))
    for (const [index, row] of text.split("\n").entries()) {
      const target = /^\s*path\s*=\s*(\S.*?)\s*$/.exec(row)?.[1];
      if (target && !submodules.find(item => item.path === target)?.initialized)
        add("missing-submodule", "blocking", file, index + 1, `Submodule ${target} is not checked out.`);
    }
  const order = { blocking: 0, high: 1, medium: 2, low: 3 };
  const key = (item: InventoryDiagnostic) => JSON.stringify(item);
  return [...new Map(found.map(item => [key(item), item])).values()].sort((a, b) =>
    order[a.severity] - order[b.severity] || a.path.localeCompare(b.path, "en") || a.line - b.line ||
    a.rule.localeCompare(b.rule, "en") || a.message.localeCompare(b.message, "en"));
}
