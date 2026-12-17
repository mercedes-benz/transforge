// Implements nfr contract.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import { dispatchRevisionFile, dispatchRevisionSummary, writeSvfFidelityReport } from "../engine/legacy-dispatch-revision.ts";
import { appendNfrRevision, readNfrRevision, reviseNfrRules, type nfrRevisionSubmission } from "../engine/nfr-contract-revision.ts";
import { nfrDelegation, nfrTopic, nfrWaiting, readNfrContract, resolveNfrChoices, saveNfrContract, signNfrContract, type nfrSubmission } from "../engine/nfr-contract.ts";
import { planNfrTwins, verifyLocalTwinImages } from "../engine/nfr-twins.ts";
import { readOperatorDecisionsReview } from "../engine/operator-decisions.ts";
import { withClient } from "../esb/dbos.ts";
import { nfrSchema } from "../playbook/nfr-schema.ts";
import { loadPlaybook } from "../playbook/schema.ts";
import { enterpriseRetryStep, lockRunAction } from "./actions.ts";
import { containedFile, nfrSchemaFile, runStatus } from "./artifacts.ts";
import { operatorDecisionGroups } from "./decision-groups.ts";
import { containedPlaybook } from "./metadata.ts";
import { timeline } from "./runtime.ts";
import { stateVersion } from "./summary.ts";
import type { z } from "zod";

/** Returns local Nfr Delegation. */
export function localNfrDelegation(mode: string, value?: string) {
  if (mode === "local" && value) return nfrDelegation.parse(JSON.parse(value));
}

async function schemaAt(root: string) {
  const file = await nfrSchemaFile(root);
  if (file) return nfrSchema.parse(JSON.parse(await readFile(file, "utf8")));
}

/** Returns nfr Contract View. */
export async function nfrContractView(repo: string, root: string, runId: string, canApprove: boolean) {
  const schema = await schemaAt(root);
  if (!schema) return;
  const [contract, workflow, review, revision] = await Promise.all([readNfrContract(runId), timeline(repo, runId),
    canApprove ? readOperatorDecisionsReview(root, 0) : undefined, readNfrRevision(root)]);
  const file = workflow?.playbookId && await containedPlaybook(repo, workflow.playbookId);
  const display = file ? (await loadPlaybook(file)).spec?.nfrSchema : undefined;
  const configured = [...new Set(schema.flatMap(row => [row.twinModule, row.assumedTwinModule]))].filter((module): module is string => {
    if (!module) return false;
    try { planNfrTwins([{ id: "preview", mode: "twin-mock", spec: module, banLegacyLibs: [] }], process.env); }
    catch { return false; }
    return module !== "twin-iam-keycloak" || Boolean(process.env.TF4_NFR_KEYCLOAK_REALM);
  });
  return { schema: schema.map(row => ({ ...row, card: row.card ?? display?.find(item => item.id === row.id)?.card })), configured,
    locked: Boolean(contract), rules: contract?.rules, revision,
    ...(review && { review: { ...review, decisions: contract?.decisions ?? review.decisions,
      groups: await operatorDecisionGroups(repo, review, workflow, true) } }) };
}

/** Returns submit Nfr Revision. */
export async function submitNfrRevision(repo: string, root: string, id: string, by: string,
  input: z.infer<typeof nfrRevisionSubmission>, delegation: z.infer<typeof nfrDelegation>) {
  return lockRunAction(id, async () => {
    const [workflow, status, contract, previous] = await Promise.all([
      timeline(repo, id), runStatus(root), readNfrContract(id), readNfrRevision(root),
    ]);
    if (delegation.runId !== id || !workflow || workflow.state !== "ERROR" || !contract || previous ||
        contract.sha256 !== input.parentSha256 || stateVersion(id, workflow, status) !== input.stateVersion) return;
    const eligible = await withClient(async client => {
      const steps = await client.listWorkflowSteps(id);
      const checkpoint = steps && enterpriseRetryStep(workflow.workflowName, workflow.state, steps);
      return checkpoint !== undefined && steps?.some(step =>
        step.functionID === checkpoint && /^enterprise:wave:\d+:verify:\d+$/.test(step.name));
    });
    if (!eligible) return;
    const file = workflow.playbookId && await containedPlaybook(repo, workflow.playbookId);
    const spec = file ? (await loadPlaybook(file)).spec : undefined;
    const definition = spec?.svfPdf?.nfr === input.nfr && spec.nfrSchema.find(row => row.id === input.nfr);
    const revised = definition && reviseNfrRules(contract, definition);
    if (!definition || !revised)
      return { status: 400, body: { error: "Only the declared SVF assumption may be revised to its PDF twin." } };
    const dispatchFile = await containedFile(root, dispatchRevisionFile);
    const frozen = dispatchFile && dispatchRevisionSummary.safeParse(JSON.parse(await readFile(dispatchFile, "utf8")));
    if (!frozen || !frozen.success)
      return { status: 409, body: { error: "A frozen source dispatch revision is required." } };
    try {
      await verifyLocalTwinImages(planNfrTwins([revised.rule], process.env).images);
    } catch {
      return { status: 409, body: { error: "The approved offline PDF twin image is unavailable." } };
    }
    const revision = await appendNfrRevision(root, contract, definition, by, delegation);
    if (revision) {
      await writeSvfFidelityReport(root, frozen.data.sourceCommit, revision.sha256);
      return { status: 202, body: revision };
    }
  });
}

/** Returns submit Nfr Contract. */
export async function submitNfrContract(repo: string, root: string, id: string, by: string, input: z.infer<typeof nfrSubmission>,
  delegation?: Parameters<typeof signNfrContract>[5]) {
  return lockRunAction(id, async () => {
    const [workflow, status, schema] = await Promise.all([timeline(repo, id), runStatus(root), schemaAt(root)]);
    if (workflow?.state !== "PENDING" || status?.state !== nfrWaiting || input.stateVersion !== stateVersion(id, workflow, status)) return;
    const rules = schema && resolveNfrChoices(schema, input.choices);
    if (!rules)
      return { status: 400, body: { error: "Provide a valid choice for every required NFR." } };
    const review = await readOperatorDecisionsReview(root, 0);
    if (Boolean(review) !== Boolean(input.decisions))
      return { status: 400, body: { error: "Submit the inventory decisions together with the NFR contract." } };
    if (review && input.decisions) {
      const groups = await operatorDecisionGroups(repo, review, workflow, true);
      for (const [kind, items, missing, existing, key] of [
        ["exclusion", input.decisions.exclusions, review.metrics.missingExclusions, review.decisions.exclusions.map(row => row.path), "path"],
        ["library", input.decisions.libraries, review.metrics.missingLibraries, review.decisions.libraries.map(row => row.id), "id"],
      ] as const) {
        const allowed = new Set([...missing, ...existing]);
        const assumptions = new Map(groups.filter(group => group.kind === kind && group.assumption)
          .flatMap(group => group.members.map(id => [id, group] as const)));
        for (const item of items) {
          const id = key === "path" && "path" in item ? item.path : "id" in item ? item.id : "";
          const expected = assumptions.get(id);
          if (!allowed.has(id) || (item.assumption && (expected?.assumption?.rule !== item.assumption.rule ||
            expected.reason !== item.reason || ("disposition" in item && item.disposition.mode !== expected.disposition?.mode))))
            return { status: 400, body: { error: "A decision is outside the reviewed inventory or does not match its assumption rule." } };
        }
      }
    }
    try { planNfrTwins(rules, process.env); }
    catch { return { status: 400, body: { error: "A selected twin has no configured provisioning adapter or pinned image." } }; }
    if (rules.some(rule => rule.mode === "twin-mock" && rule.spec === "twin-iam-keycloak") && !process.env.TF4_NFR_KEYCLOAK_REALM)
      return { status: 400, body: { error: "The selected Keycloak twin requires a configured fixture realm." } };
    if (!await saveNfrContract(signNfrContract(id, input, rules, by, new Date().toISOString(), delegation))) return;
    const contract = await readNfrContract(id);
    if (!contract) throw new Error("NFR contract was not persisted.");
    await withClient(client => client.send(id, { sha256: contract.sha256 }, nfrTopic, contract.sha256));
    return { status: 202, body: { id, sha256: contract.sha256 } };
  });
}
