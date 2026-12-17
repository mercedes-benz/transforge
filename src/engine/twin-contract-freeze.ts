// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { twinPlaybookSchema } from "../../modules/twin-browser-api/playbook.ts";
import type { Esb } from "../esb/index.ts";
import { fossMapping } from "../project/foss-mapping.ts";
import { fileTrackAssignments } from "../project/legacy-decisions.ts";
import { writeJson } from "./fsutil.ts";
import { twinRuntimeContract } from "./twin-contract.ts";
import type { loadTwinProject } from "./twin-project.ts";

export const twinContractWaiting = "waiting_twin_contract";
export const legacyContractWaiting = "waiting_legacy_contract";
export const twinContractGate = "twin-contract";
export const draftFile = "twin-contract-draft.json";
export const frozenFile = "receipts/twin-contract-freeze.json";
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const apiCheck = z.strictObject({ id: z.string(), method: z.enum(["GET", "POST"]),
  path: z.union([z.string(), z.strictObject({ legacy: z.string(), target: z.string() })]),
  expectedStatus: z.union([z.number(), z.strictObject({ legacy: z.number(), target: z.number() })]),
  compareFields: z.array(z.string()), compareArrayCounts: z.array(z.string()), requestDigest: digest });
const contract = z.strictObject({
  version: z.literal(1), source: z.string().regex(/^[0-9a-f]{40}$/), project: z.string(), playbook: z.string(),
  api: z.array(apiCheck).min(1), schema: twinRuntimeContract.nullable(),
  behavior: z.strictObject({ browser: twinPlaybookSchema.shape.browser, visual: twinPlaybookSchema.shape.visualParity }),
  goldenMaster: twinPlaybookSchema.shape.goldenMaster,
});
export type FrozenTwinContract = z.infer<typeof contract>;
export const legacyContract = z.strictObject({
  kind: z.literal("legacy-conversion"), version: z.literal(1), source: z.string().regex(/^[0-9a-f]{40}$/),
  inventoryDigest: digest, entryPoints: z.json(), schema: z.json(), fossMapping, replayDigest: digest.optional(),
  nfrDigest: digest.optional(),
  fileTrackAssignments: fileTrackAssignments.optional(),
  moduleCoverage: z.json().optional(),
});
const reviewContract = z.union([contract, legacyContract]);
export const twinContractSubmission = z.strictObject({ digest, reason: z.string().trim().min(1).max(500) });
const approval = twinContractSubmission.extend({ by: z.string().min(1).max(128), at: z.iso.datetime() });
const receipt = z.strictObject({ runId: z.string(), contract: reviewContract, approval });

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
export const contractDigest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");

export function twinContract(project: Awaited<ReturnType<typeof loadTwinProject>>, playbook: z.infer<typeof twinPlaybookSchema>) {
  return contract.parse({ version: 1, source: project.source.commit, project: project.name, playbook: playbook.id,
    api: playbook.api.map(({ id, method, path, expectedStatus, compareFields, compareArrayCounts, ...request }) =>
      ({ id, method, path, expectedStatus, compareFields, compareArrayCounts, requestDigest: contractDigest(request) })),
    schema: project.runtimeContract ?? null, behavior: { browser: playbook.browser, ...(playbook.visualParity && { visual: playbook.visualParity }) },
    ...(playbook.goldenMaster && { goldenMaster: playbook.goldenMaster }) });
}

export async function readTwinContract(file: string) {
  const value = reviewContract.parse(JSON.parse(await readFile(file, "utf8")));
  return { contract: value, digest: contractDigest(value) };
}

export async function freezeTwinContract(esb: Esb, runDir: string, runId: string, value: z.infer<typeof reviewContract>,
  status: (state: string, extra?: object) => Promise<void>, waiting?: () => Promise<void>, checkpoint = esb.step.bind(esb)) {
  const expected = contractDigest(value);
  await checkpoint("twin:contract-draft", async () => {
    await writeJson(path.join(runDir, draftFile), value);
    await status("kind" in value ? legacyContractWaiting : twinContractWaiting, { contractDigest: expected });
  });
  await waiting?.();
  for (let i = 0; i < 12; i++) {
    const message = await esb.waitForApproval(twinContractGate, 3600);
    if (!message) break;
    const choice = approval.safeParse(message);
    if (!choice.success || choice.data.digest !== expected) continue;
    return checkpoint("twin:contract-freeze", async () => {
      if ((await readTwinContract(path.join(runDir, draftFile))).digest !== expected)
        throw new Error("The contract draft changed; restart for a new review.");
      await writeJson(path.join(runDir, frozenFile), receipt.parse({ runId, contract: value, approval: choice.data }));
      return expected;
    });
  }
  await checkpoint("twin:contract-unapproved", () => status("contract-approval-failed"));
  throw new Error("Twin generation requires approval of the current contract.");
}

async function assertContract(runDir: string, runId: string, expected: string) {
  const file = path.join(runDir, frozenFile);
  const sealed = receipt.parse(JSON.parse(await readFile(file, "utf8")));
  if (sealed.runId !== runId || sealed.approval.digest !== expected || contractDigest(sealed.contract) !== expected)
    throw new Error("The frozen twin contract does not match the approved digest.");
  return sealed.contract;
}

export async function assertTwinContract(runDir: string, runId: string, expected: string) {
  return contract.parse(await assertContract(runDir, runId, expected));
}

export async function assertLegacyContract(runDir: string, runId: string, expected: string) {
  return legacyContract.parse(await assertContract(runDir, runId, expected));
}
