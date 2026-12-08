// Implements source only.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { git, writeJson } from "./fsutil.ts";
import { reportName } from "./nfr-stage.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import type { Project } from "../project/schema.ts";

const liveGates = {
  "legacy-sign-in": "DEFERRED", "live-crawl": "DEFERRED", "replay-capture": "DEFERRED",
  "live-baseline-parity": "DEFERRED", "runtime-evidence-integrity": "DEFERRED", deployment: "DEFERRED",
} as const;
/** Defines source Only Waiting. */
export const sourceOnlyWaiting = "waiting_source_only";
/** Defines source Only Topic. */
export const sourceOnlyTopic = "source-only-confirmed";

/** Returns source Only Evidence. */
export function sourceOnlyEvidence(settings: NonNullable<Project["sourceOnly"]>, rules: LockedNfrRules,
  ready: readonly string[], contractSha256: string) {
  const input = (id: string, module: string) => {
    const rule = rules.find(rule => rule.id === id && rule.mode === "assume" && rule.assumedTwinModule === module);
    if (!rule || !ready.includes(module)) throw new Error(`Source-only requires a locked, provisioned ${module} assumption.`);
    return { status: "ASSUMED" as const, productionEvidence: "DEFERRED" as const, nfr: rule.id, specification: rule.spec };
  };
  return { mode: "source-only" as const, contractSha256, gates: liveGates, inputs: {
    "production-schedule": input(settings.scheduleNfr, "virtual-clock"),
    "database-access": input(settings.databaseNfr, "generated-seed-db"),
  } };
}

/** Describes source Only Evidence. */
export type SourceOnlyEvidence = ReturnType<typeof sourceOnlyEvidence>;
/** Defines source Only Banner. */
export const sourceOnlyBanner = "> **Unverified parity:** Source-only conversion. Do not treat this branch as a parity-verified release.\n";

/** Record Source Only. */
export async function recordSourceOnly(runDir: string, repository: string, evidence: SourceOnlyEvidence, by: string) {
  const items = Object.entries(evidence.gates).map(([gate, status]) => `- ${gate}: **${status}**`);
  const inputs = Object.entries(evidence.inputs).map(([name, input]) => `- ${name}: **ASSUMED** (${input.nfr}); production evidence **DEFERRED**.`);
  const report = `\n## Source-only (parity deferred)\n\n${sourceOnlyBanner}\n${[...items, ...inputs].join("\n")}\n`;
  await writeJson(path.join(runDir, "inventory", "source-only-metrics.json"), evidence);
  await writeJson(path.join(runDir, "receipts", "source-only.json"), { by, contractSha256: evidence.contractSha256 });
  await appendFile(path.join(runDir, "docs", "parity-reports", reportName(repository)), report);
  const target = path.join(runDir, "target");
  await writeFile(path.join(target, "README.md"), `# Source-only candidate\n\n${report}`);
  git(target, ["add", "--", "README.md"]);
  git(target, ["commit", "--quiet", "-m", "tf4: label source-only candidate as unverified"]);
}
