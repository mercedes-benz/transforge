// Implements build diagnostics.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Describes build Diagnostic. */
export type BuildDiagnostic = { file: string; message: string };

const source = /^(?:\/work\/source\/)?((?:backend|web)\/[\w./-]+?)(?::\[(\d{1,7}),(\d{1,7})\]|\((\d{1,7}),(\d{1,7})\)|:(\d{1,7}):(\d{1,7}))\s*:?\s+(.+)$/;
const ansi = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");

/** Build Diagnostics. */
export function buildDiagnostics(log: string, maven: boolean, compileOnly = false): BuildDiagnostic[] {
  const result = new Map<string, BuildDiagnostic>();
  for (const raw of log.split("\n")) {
    const line = raw.replace(ansi, "").trim();
    const error = /^\[ERROR\]\s+(.+)$/.exec(line)?.[1];
    const match = source.exec(error ?? line) ??
      (!maven && /^(?:src\/|vite\.config\.)/.test(line) ? source.exec(`web/${line}`) : null);
    if (compileOnly && (!match || (maven ? !error || !match[1]?.endsWith(".java") :
      !/^error TS\d+:/.test(match[8] ?? "")))) continue;
    const plugin = maven && error && /^Failed to execute goal ([\w.:-]{1,160}) on project [\w.-]+:\s+(.+)$/.exec(error);
    const pom = maven && error && /^(?:Non-resolvable parent POM|Malformed POM|Non-parseable POM|Could not resolve dependencies)\b/.test(error);
    const file = match?.[1] ?? (plugin || pom ? "backend/pom.xml" : undefined);
    const detail = match?.[8] ?? (plugin ? `${plugin[1]}: ${plugin[2]}` : pom ? error : undefined);
    if (!file || file.length > 240 || !detail || file.split("/").some(part => !part || part === "." || part === "..") ||
        /\b(?:password|passwd|secret|token|credential|authorization|api[-_]?key)\b/i.test(detail)) continue;
    const clean = detail.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, "[URL omitted]")
      .replace(/(?:^|[\s('"])\/(?:[\w.-]+\/)+[^\s,;)'"]*/g, " [path omitted]")
      .slice(0, 280);
    const position = match ? `:${match[2] ?? match[4] ?? match[6]}:${match[3] ?? match[5] ?? match[7]}` : "";
    const message = Array.from(clean, char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char).join("");
    const diagnostic = { file, message: `${file}${position}: ${message}` };
    result.set(diagnostic.message, diagnostic);
    if (result.size === 16) break;
  }
  return [...result.values()];
}

const msbuild = /^(?:\/work\/source\/)?(backend\/[\w./-]+?)(?:\((\d{1,7}),(\d{1,7})(?:,\d{1,7},\d{1,7})?\))?\s*:\s+(error)\s+([A-Z]{2,4}\d{1,5}):\s+(.+?)(?:\s+\[[^\]]+\])?$/;

/** Returns MSBuild error diagnostics; with `compileOnly`, only C# compiler errors. */
export function dotnetBuildDiagnostics(log: string, compileOnly = false): BuildDiagnostic[] {
  const result = new Map<string, BuildDiagnostic>();
  for (const raw of log.split("\n")) {
    const match = msbuild.exec(raw.replace(ansi, "").trim());
    if (!match || (compileOnly && !match[5]!.startsWith("CS")) || match[1]!.length > 240 ||
      match[1]!.split("/").some(part => !part || part === "." || part === "..") ||
      /\b(?:password|passwd|secret|token|credential|authorization|api[-_]?key)\b/i.test(match[6]!)) continue;
    const detail = match[6]!.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, "[URL omitted]")
      .replace(/(?:^|[\s('"])\/(?:[\w.-]+\/)+[^\s,;)'"]*/g, " [path omitted]").slice(0, 280);
    const position = match[2] ? `:${match[2]}:${match[3]}` : "";
    const text = Array.from(detail, char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char).join("");
    const message = `${match[1]}${position}: ${match[5]}: ${text}`;
    result.set(message, { file: match[1]!, message });
    if (result.size === 16) break;
  }
  return [...result.values()];
}

/** Returns compiler Diagnostics. */
export function compilerDiagnostics(log: string, stage: string) {
  if (stage === "dotnet publish") return dotnetBuildDiagnostics(log, true);
  if (stage === "npm build") return withModuleHints(buildDiagnostics(log, false, true));
  if (stage === "Maven package" && /(?:\bCOMPILATION ERROR\b|\bCompilation failure\b)/.test(log.replace(ansi, "")))
    return buildDiagnostics(log, true, true);
  return [];
}

const moduleError = /error (?:TS2307|TS2792|TS7016): .*?module '([^']+)'/;
const packageFiles = ["web/package.json", "web/package-lock.json", "web/tsconfig.json"];

/** Returns the declaration package for a bare module specifier, or nothing for relative and absolute ones. */
export function typesPackage(specifier: string) {
  if (/^(?:[./]|[a-z][a-z0-9+.-]*:)/i.test(specifier)) return;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1);
  if (specifier.startsWith("@") && name.length < 2) return;
  return `@types/${name.length === 2 ? `${name[0]!.slice(1)}__${name[1]}` : name[0]}`;
}

/** Explains how to resolve a module the TypeScript build cannot find, and lets the repair edit the package files it names. */
export function withModuleHints(rows: BuildDiagnostic[]): BuildDiagnostic[] {
  const hints = new Map<string, string>();
  const hinted = rows.map(row => {
    const specifier = moduleError.exec(row.message)?.[1];
    const types = specifier && typesPackage(specifier);
    if (!types) return row;
    const hint = `Add the package's type declarations (${types}) to web/package.json devDependencies at a version listed in /work/input/contract/npm-catalog.txt, ` +
      "with the matching package-lock.json entries (exact version and registry \"resolved\" URL), and make sure the TypeScript build resolves node_modules " +
      '(moduleResolution "bundler" or "node10" in the tsc invocation or tsconfig, and jsx "react-jsx" or "react" for .tsx).';
    hints.set(row.file, hint);
    return { ...row, message: `${row.message} ${hint}` };
  });
  const [hint] = hints.values();
  return hint ? [...hinted, ...packageFiles.filter(file => !hinted.some(row => row.file === file)).map(file => ({ file, message: `Edit ${file} as described in the module-resolution diagnostic: ${hint.slice(0, hint.indexOf(" to web/package.json"))}.` }))] : hinted;
}

const platformModule = /Cannot find module '((?:@[\w.-]+\/)?[\w.-]*(?:linux|darwin|win32|android|freebsd|openharmony)[\w.-]*)'/;
const nativeFile = /Cannot find module '(\.{1,2}\/[^'\s]*\.node)'/;

/** Explains a native module or platform package that the web build could not load, which the candidate cannot fix. */
export function nativeModuleMiss(log: string) {
  const text = log.replace(ansi, "");
  const name = platformModule.exec(text)?.[1];
  if (name) return `The offline npm cache is missing the platform package ${name} needed by the web build; this is a verifier environment problem, not a candidate defect.`;
  const file = nativeFile.exec(text)?.[1];
  if (file) return `The web build could not load the native module ${file}; the offline npm cache is missing its platform package. This is a verifier environment problem, not a candidate defect.`;
}
