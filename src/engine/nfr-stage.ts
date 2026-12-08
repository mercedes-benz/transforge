// Implements nfr stage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { NfrDefinition } from "../playbook/nfr-schema.ts";
import { nfrChoiceModesMatch, nfrTopic, nfrWaiting, readNfrContract, resolveNfrChoices } from "./nfr-contract.ts";
import type { Stage } from "./types.ts";

const reviewTimeout = 604800;
const modeLabel = { provide: "Provided", "twin-mock": "Twin-Mock", assume: "Assumed" };

/** Report Name. */
export function reportName(target: string) {
  const name = path.basename(target).replace(/\.git$/i, "").toLowerCase();
  const safe = name.replace(/[^a-z0-9-]/g, "-").slice(0, 60);
  return `${safe || "conversion"}-parity.md`;
}

/** Returns lock Nfr Contract. */
export async function lockNfrContract(stage: Pick<Stage, "esb" | "run">, runId: string, runDir: string, schema: NfrDefinition[],
  status: (state: string) => Promise<string>, target?: string) {
  return (await lockNfrReview(stage, runId, runDir, schema, status, target)).rules;
}

/** Returns lock Nfr Review. */
export async function lockNfrReview(stage: Pick<Stage, "esb" | "run">, runId: string, runDir: string, schema: NfrDefinition[],
  status: (state: string) => Promise<string>, target?: string) {
  const frozenSchema = await stage.run("nfr:snapshot", async () => {
    await writeFile(path.join(runDir, "nfr_schema.json"), JSON.stringify(schema, null, 2));
    return schema;
  });
  await status(nfrWaiting);
  const signal = await stage.esb.receive<{ sha256: string }>(nfrTopic, reviewTimeout);
  return stage.run("nfr:lock", async () => {
    const contract = signal && await readNfrContract(runId);
    const rules = contract && resolveNfrChoices(frozenSchema, contract.choices);
    if (!contract || !rules || signal?.sha256 !== contract.sha256 ||
        !nfrChoiceModesMatch(contract.choices, contract.rules) || JSON.stringify(rules) !== JSON.stringify(contract.rules))
      throw new Error("A verified operator NFR contract is required.");
    await writeFile(path.join(runDir, "nfr_contract.json"), JSON.stringify(contract, null, 2), { mode: 0o600 });
    if (target) {
      const reportDir = path.join(runDir, "docs", "parity-reports");
      await mkdir(reportDir, { recursive: true });
      const choices = contract.rules.map(rule => `- ${rule.id}: **${modeLabel[rule.mode]}**${rule.mode === "assume" ? ` — ${rule.spec}` : ""}`).join("\n");
      const assumptions = [...(contract.decisions?.exclusions ?? []), ...(contract.decisions?.libraries ?? [])]
        .flatMap(item => item.assumption ? [`- ${"path" in item ? item.path : item.id}: assumed (${item.assumption.rule})`] : []);
      await writeFile(path.join(reportDir, reportName(target)), `# Run parity report\n\nNFR contract SHA-256: ${contract.sha256}\n\n${choices}\n\nAssumed inventory decisions: ${assumptions.length}\n\n${assumptions.join("\n")}\n\nNo per-slice business or UI parity had been measured when these choices were locked. The exact specifications are in the locked NFR contract.\n`);
    }
    return contract;
  });
}
