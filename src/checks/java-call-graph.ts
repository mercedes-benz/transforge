// Implements java call graph.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withJavaSource } from "./java-source.ts";

const runner = fileURLToPath(new URL("./java/Wiring.java", import.meta.url));
const specializedRunner = fileURLToPath(new URL("./java/SpecializedWiring.java", import.meta.url));
type Diagnostic = { file: string; message: string };
/** Describes dispatch Predicate. */
export type DispatchPredicate = { keyColumn: string; keyValue: string; valueColumn: string; value: string };
/** Describes dispatch Prerequisite. */
export type DispatchPrerequisite = { id: string; table: string; predicate: DispatchPredicate | "review-required" };
const prerequisiteReasons = ["unregistered-route", "unresolved-deny-path", "wrong-table", "predicate-mismatch",
  "frozen-predicate-unresolved", "unparameterized-query"] as const;
/** Describes prerequisite Reason. */
export type PrerequisiteReason = typeof prerequisiteReasons[number];
/** Describes prerequisite Failure. */
export type PrerequisiteFailure = DispatchPrerequisite & { endpoint: string; reason: PrerequisiteReason; files: string[];
  registrationMove?: [configuration: string, application: string] };
/** Describes lock Claim Keys. */
export type LockClaimKeys = { tableId: string; dateGetter: string; companyGetter: string; company: string;
  categories: string[]; separator: string };
/** Describes java Endpoint Proof. */
export type JavaEndpointProof = "void-form" | "session-only" | { kind: "conditional-lock"; table: string; keys?: LockClaimKeys | "review-required" } |
  { kind: "svf-pdf"; endpoint: "/v1/render" };
type UnwiredReason = "route" | "flow" | "prerequisite" | "void-form" | "session-only" | "conditional-lock" | "svf-pdf";

function runJava(root: string, script: string, args: string[], files: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile("java", ["--source", "17", script, ...args], {
      cwd: root, encoding: "utf8", env: { PATH: process.env.PATH }, timeout: 45_000, maxBuffer: 2_000_000,
    }, (error, output) => { if (error) reject(error); else resolve(output); });
    child.stdin?.on("error", reject);
    child.stdin?.end(files.join("\n") + "\n");
  });
}

/** Check Java Call Graph. */
export async function checkJavaCallGraph(root: string, sources: string[], expectedEndpoints: string[], bannedLibraries: string[] = [],
  routes: Record<string, string> = {}, partial = false, prerequisites: Record<string, DispatchPrerequisite[]> = {},
  proofs: Record<string, JavaEndpointProof> = {}) {
  const failing = { passed: false, checked: [], unwired: [], missing: expectedEndpoints, forbidden: [], invalid: true,
    diagnostics: undefined as Diagnostic[] | undefined,
    unwiredReasons: undefined as Record<string, UnwiredReason> | undefined,
    missingPrerequisites: undefined as PrerequisiteFailure[] | undefined };
  if (!sources.length || (!partial && !expectedEndpoints.length) || new Set(sources).size !== sources.length ||
    new Set(expectedEndpoints).size !== expectedEndpoints.length || bannedLibraries.some(name => !/^[\w.-]{1,60}$/.test(name))) return failing;
  try {
    const expectedRoutes = Object.entries(routes).map(([key, route]) => {
      if (!expectedEndpoints.includes(key) || !/^[\w.$]+#[\w$]+\/\d+$/.test(key) || !/^\/[a-z0-9/-]+$/.test(route)) throw new Error("Invalid route contract.");
      return `${key}=${route}`;
    });
    const expectedPrerequisites = Object.entries(prerequisites).flatMap(([key, entries]) => entries.map(({ id, table, predicate }) => {
      if (!Object.hasOwn(routes, key) || !/^[\w.$]+#[\w$]+\/\d+$/.test(id) || !/^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/.test(table))
        throw new Error("Invalid dispatch prerequisite.");
      if (predicate === "review-required") return `+${key}=${table.toLowerCase()}`;
      const { keyColumn, keyValue, valueColumn, value } = predicate;
      if (![keyColumn, valueColumn].every(column => /^[A-Za-z_][A-Za-z_0-9]{0,62}$/.test(column)) ||
          ![keyValue, value].every(constant => /^[A-Za-z0-9_-]{1,64}$/.test(constant))) throw new Error("Invalid dispatch predicate.");
      return `+${key}=${[table.toLowerCase(), keyColumn.toLowerCase(), keyValue, valueColumn.toLowerCase(), value].join(",")}`;
    }));
    if (new Set(expectedPrerequisites).size !== expectedPrerequisites.length) return failing;
    const expectedProofs: string[] = [], specialProofs: string[] = [];
    const kinds = new Map<string, UnwiredReason>();
    for (const [key, proof] of Object.entries(proofs)) {
      if (!Object.hasOwn(routes, key)) throw new Error("Invalid Java endpoint proof.");
      if (proof === "void-form") expectedProofs.push(`!${key}=void-form`);
      else if (proof === "session-only") {
        kinds.set(key, proof);
        if (prerequisites[key]?.length) specialProofs.push(`${key}=session-only`);
      } else if (proof.kind === "conditional-lock" && /^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/.test(proof.table)) {
        kinds.set(key, proof.kind);
        if (proof.keys === "review-required") continue;
        const fields = proof.keys ? [proof.keys.tableId, proof.keys.dateGetter, proof.keys.companyGetter,
          proof.keys.company, ...proof.keys.categories, proof.keys.separator] : [];
        if (fields.length && (fields.length !== 9 || fields.slice(0, -1).some(field => !/^[\w-]{1,64}$/.test(field)) ||
          new Set(fields.slice(4, 8)).size !== 4 || !/^[~|:_-]$/.test(fields[8]!))) throw new Error("Invalid lock claim keys.");
        specialProofs.push(`${key}=${proof.kind},${[proof.table, ...fields].join(",")}`);
      } else if (proof.kind === "svf-pdf" && proof.endpoint === "/v1/render") {
        kinds.set(key, proof.kind);
        specialProofs.push(`${key}=${proof.kind},${proof.endpoint}`);
      } else throw new Error("Invalid Java endpoint proof.");
    }
    const checkout = await realpath(root);
    const files = await Promise.all(sources.map(async relative => {
      if (!relative.endsWith(".java") || relative.split("/").some(part => !part || part === "." || part === "..") || /[\\\r\n]/.test(relative))
        throw new Error("Invalid source path.");
      const full = path.join(checkout, relative);
      if (await realpath(full) !== full) throw new Error("Linked Java source is not supported.");
      const info = await stat(full);
      if (!info.isFile() || info.size > 1_000_000) throw new Error("Invalid Java source file.");
      return full;
    }));
    const [stdout, specialized] = await Promise.all([
      withJavaSource(runner, ["WiringDataFlow.java", "DispatchWiring.java", "DispatchDenyPath.java"], source =>
        runJava(checkout, source, [...bannedLibraries.map(name => name.toLowerCase()), ...expectedRoutes,
          ...expectedPrerequisites, ...expectedProofs], files)),
      specialProofs.length ? withJavaSource(specializedRunner, ["SpecializedLock.java", "SpecializedSession.java",
        "SpecializedFlow.java", "SpecializedClaimKeys.java", "SpecializedPdf.java"], source =>
        runJava(checkout, source, specialProofs, files)) : "",
    ]);
    const passedSpecialized = new Set(specialized.trim().split("\n").filter(Boolean));
    const records = stdout.trim().split("\n").filter(Boolean).map(line => line.split("\t"));
    for (const row of records) {
      const [status, key, reason] = row;
      if (!key || !kinds.has(key) || status !== "P" && (status !== "F" || reason !== "flow")) continue;
      row.splice(0, row.length, ...passedSpecialized.has(key) ? ["P", key] : ["F", key, kinds.get(key)!]);
    }
    const checked = records.filter(([kind]) => kind === "P" || kind === "F").map(([, key]) => key!).sort();
    const unwired = records.filter(([kind]) => kind === "F").map(([, key]) => key!).sort();
    const unwiredReasons = Object.fromEntries(records.flatMap(([kind, key, reason]) =>
      kind === "F" && key && (reason === "route" || reason === "flow" || reason === "prerequisite" || reason === "void-form" ||
        reason === "session-only" || reason === "conditional-lock" || reason === "svf-pdf") ? [[key, reason] as const] : []));
    const sourcePaths = (indices?: string) => (indices ?? "").split(",").flatMap(index =>
      /^\d+$/.test(index) && sources[Number(index)] ? [sources[Number(index)]!] : []);
    const missingPrerequisites: PrerequisiteFailure[] = records.flatMap(([kind, key, table, reason, indices, move]) =>
      kind === "G" && key && prerequisiteReasons.includes(reason as PrerequisiteReason) ?
        (prerequisites[key] ?? []).filter(item => item.table.toLowerCase() === table)
          .map(item => {
            const [configuration, application] = sourcePaths(move);
            return { ...item, endpoint: key, reason: reason as PrerequisiteReason, files: sourcePaths(indices),
              ...(configuration && application && { registrationMove: [configuration, application] }) };
          }) : []);
    const forbidden = records.filter(([kind]) => kind === "B").map(([, library]) => library!);
    const missing = expectedEndpoints.filter(key => !checked.includes(key));
    const diagnostics = records.flatMap(([kind, index, line, column, code]) => {
      const file = index && /^\d+$/.test(index) ? sources[Number(index)] : undefined;
      return kind === "D" && file && /^\d+$/.test(line ?? "") && /^\d+$/.test(column ?? "") &&
        /^compiler\.err\.[\w.]+$/.test(code ?? "") ? [{ file, message: `${file}:${line}:${column}: ${code}` }] : [];
    });
    const invalid = records.some(([kind, value]) => !["P", "F", "B", "D", "G"].includes(kind!) || !value) ||
      new Set(checked).size !== checked.length;
    return { checked, unwired, forbidden, missing, invalid, ...(missingPrerequisites.length ? { missingPrerequisites } : {}),
      ...(diagnostics.length ? { diagnostics } : {}),
      ...(Object.keys(unwiredReasons).length ? { unwiredReasons } : {}),
      passed: !invalid && !missing.length && !unwired.length && !forbidden.length };
  } catch { return failing; }
}
