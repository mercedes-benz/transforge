// Names the stage of a failed deployment verification and turns it into actionable, secret-free diagnostics.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { BuildDiagnostic } from "./build-diagnostics.ts";
import { backendLayout, type BackendTarget } from "../playbook/target-stack.ts";
import { migrationContractMessage } from "./migration-sources.ts";
import { sanitizeParityMessage } from "./parity-failure.ts";

/** Stages of deployment verification that a candidate's own defects can fail. */
export type DeploymentStage = "flyway" | "seed" | "candidate-startup" | "health" | "schema";
/** Describes a candidate-attributable deployment failure. */
export type StageFailure = { stage: DeploymentStage; reason: string; table?: string; file?: string };
const streamText = (value: unknown) => Buffer.isBuffer(value) ? value.toString("utf8") : typeof value === "string" ? value : "";

/** Reports that the candidate failed a named deployment stage. */
export class DeploymentStageError extends Error {
  constructor(readonly stage: DeploymentStage, reason: string, readonly table?: string, readonly file?: string) {
    super(reason);
    this.name = "DeploymentStageError";
  }
}

/** Removes credentials, connection strings, program text and excess length from verifier output. */
export function sanitizeDeploymentReason(text: string) {
  return sanitizeParityMessage(text
    .replace(/\bjdbc:[a-z0-9]+:\/\/[^\s'"]*/gi, "jdbc:[omitted]")
    .replace(/\b(?:PG|FLYWAY_|POSTGRES_|SPRING_DATASOURCE_)?PASSWORD\b\s*[=:]\s*\S+/gi, "password=[omitted]")
    .replace(/-password[=\s]\S+/gi, "-password=[omitted]")
    .replace(/\bpostgres(?:ql)?:\/\/\S+/gi, "postgresql://[omitted]")
    .replace(/ -[ce] [\s\S]*$/, "")).slice(0, 1500);
}

/** Prefers the remote stderr/stdout of a failed exec over the command line in its message. */
export function execOutput(error: unknown) {
  const output = [streamText((error as { stderr?: unknown })?.stderr), streamText((error as { stdout?: unknown })?.stdout)].join("\n").trim();
  return output || (error instanceof Error ? error.message : "unknown error");
}

/** Classifies a verifier error: stage errors are the candidate's, anything else is infrastructure. */
export function deploymentFailure(error: unknown): { patchable: boolean; stage?: StageFailure; reason: string } {
  if (error instanceof DeploymentStageError)
    return { patchable: true, reason: sanitizeDeploymentReason(error.message),
      stage: { stage: error.stage, reason: sanitizeDeploymentReason(error.message), ...(error.table && { table: error.table }), ...(error.file && { file: error.file }) } };
  return { patchable: false, reason: sanitizeDeploymentReason(execOutput(error)) };
}

/** Tells repair how to satisfy the Flyway migration contract. */
export const migrationContractAdvice = "Create V<version>__<description>.sql migrations for the migrated tables from the frozen schema contract " +
  "and remove schema.sql-style initialisation (schema.sql, data.sql, Hibernate DDL); the verifier applies only committed versioned migrations.";
const startupFiles = ["backend/src/main/resources/application.properties"];

/** Points repair at the files that can cause the failed stage. */
export async function deploymentDiagnostics(targetDir: string, failure?: StageFailure, backend: BackendTarget = "spring-boot"): Promise<BuildDiagnostic[]> {
  if (!failure) return [];
  const migrationDir = backendLayout[backend].migrations;
  const names = await readdir(path.join(targetDir, migrationDir)).catch(() => [] as string[]);
  const migrations = names.filter(name => name.endsWith(".sql")).sort().map(name => `${migrationDir}/${name}`);
  const file = (name: string) => migrations.find(item => item.endsWith(`/${name}`));
  if (failure.stage === "flyway" && failure.reason.startsWith(migrationContractMessage))
    return [{ file: migrationDir, message: `${migrationContractAdvice} ${failure.reason}` }];
  if (failure.stage === "flyway")
    return [{ file: (failure.file && file(failure.file)) ?? migrationDir, message: `Flyway migration failed: ${failure.reason}` }];
  if (failure.stage === "seed") {
    let owner: string | undefined;
    for (const item of migrations) {
      const text = await readFile(path.join(targetDir, item), "utf8").catch(() => "");
      if (failure.table && new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?"?${failure.table.replace(/\W/g, "")}"?\\s*\\(`, "i").test(text)) { owner = item; break; }
    }
    return [{ file: owner ?? migrationDir, message: `the reviewed seed rows for ${failure.table ?? "a migrated table"} must insert into the migrated table: ${failure.reason}` }];
  }
  if (failure.stage === "schema") return [{ file: migrationDir, message: `The migrated schema could not be observed: ${failure.reason}` }];
  if (backend === "aspnet-core") return ["backend/appsettings.json", "backend/src/Program.cs"]
    .map(item => ({ file: item, message: `The candidate failed ${failure.stage}: ${failure.reason}` }));
  const application = await readdir(path.join(targetDir, "backend/src/main/java"), { recursive: true }).catch(() => [] as string[]);
  const main = application.map(String).find(name => /Application\.java$/.test(name));
  return [...startupFiles, ...(main ? [`backend/src/main/java/${main}`] : [])]
    .map(item => ({ file: item, message: `The candidate failed ${failure.stage}: ${failure.reason}` }));
}

/** Extracts the failing migration and its error lines from Flyway's log; returns nothing if the log has no failure. */
export function flywayFailure(log: string) {
  const lines = log.split("\n").map(line => line.trim()).filter(line => /\b(?:ERROR|Migration \S+ failed|SQL State|Message|Location|Line)\b/.test(line));
  if (!lines.length) return;
  const file = /Migration (V[\w.]+__[\w-]+\.sql) failed/.exec(log)?.[1];
  return new DeploymentStageError("flyway", lines.slice(-12).join(" | "), undefined, file);
}

/** Names the table whose seed insert failed, using the psql script line number of the Postgres error. */
export function seedFailure(error: unknown, tables: readonly string[]) {
  const output = execOutput(error);
  const message = /ERROR:\s*([^\n]+)/.exec(output)?.[1];
  if (!message) return error;
  const line = Number(/:(\d+):\s*ERROR:/.exec(output)?.[1]);
  return new DeploymentStageError("seed", `ERROR: ${message}`, tables[line - 3]);
}
