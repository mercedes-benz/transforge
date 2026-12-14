// Describes the backend target of a playbook stack.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { TargetStack } from "./schema.ts";

/** Identifies the generated backend framework. */
export type BackendTarget = "spring-boot" | "aspnet-core";

/** Source, migration and gate conventions per generated backend. */
export const backendLayout: Record<BackendTarget, { sources: string; extension: RegExp; migrations: string;
  gate: "java-call-graph" | "csharp-call-graph"; label: "Java" | "C#" }> = {
  "spring-boot": { sources: "backend/src/main/java", extension: /\.java$/, migrations: "backend/src/main/resources/db/migration",
    gate: "java-call-graph", label: "Java" },
  "aspnet-core": { sources: "backend/src", extension: /\.cs$/, migrations: "backend/db/migration", gate: "csharp-call-graph", label: "C#" },
};

/** Returns the backend framework of a target stack; Spring Boot is the default. */
export const backendTarget = (stack?: TargetStack): BackendTarget => stack && "dotnet" in stack ? "aspnet-core" : "spring-boot";

/** Describes a target stack for prompts and status displays. */
export const describeTargetStack = (stack: TargetStack) => "dotnet" in stack ?
  `.NET ${stack.dotnet}, ASP.NET Core ${stack.aspnetCore}, React ${stack.react}` :
  `Java ${stack.java}, Spring Boot ${stack.springBoot}, React ${stack.react}`;
