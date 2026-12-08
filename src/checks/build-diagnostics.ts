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

/** Returns compiler Diagnostics. */
export function compilerDiagnostics(log: string, stage: string) {
  if (stage === "npm build") return buildDiagnostics(log, false, true);
  if (stage === "Maven package" && /(?:\bCOMPILATION ERROR\b|\bCompilation failure\b)/.test(log.replace(ansi, "")))
    return buildDiagnostics(log, true, true);
  return [];
}
