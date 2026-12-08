// Implements legacy wiring stage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { legacyPublicationDecision, type LegacyGateMetrics } from "../../modules/decision-rules/index.ts";
import { checkJavaCallGraph } from "../checks/java-call-graph.ts";
import type { verifyRuntimeParity } from "../checks/signed-runtime-evidence.ts";
import type { verifyLegacyDeployment } from "../checks/legacy-deployment.ts";
import type { verifyLegacyArchitecture } from "../checks/legacy-architecture.ts";
import type { verifyLegacyTraceability } from "../checks/legacy-traceability-gate.ts";
import { checkTypescriptApiWiring } from "../checks/typescript-api-wiring.ts";
import type { EnterpriseBuild } from "../checks/verify-image-builder.ts";
import { writeJson } from "./fsutil.ts";
import { bindJavaObligations, dispatchPublicationBlock, javaProofDiagnostic, missingPdfInterface, waveDispatchReview,
  type DispatchProofContext, type JavaObligations } from "./legacy-dispatch-revision.ts";
import type { LegacyEntryPoints } from "./legacy-entry-points.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import { nfrVerdict } from "./nfr-verdict.ts";
import type { SourceOnlyEvidence } from "./source-only.ts";

async function candidateFiles(root: string, folder: string, extension: RegExp) {
  const result: string[] = [];
  async function visit(directory: string, depth: number) {
    if (depth > 24) throw new Error("Candidate tree exceeds verification depth.");
    const full = path.join(root, directory);
    const entries = await realpath(full).then(actual => {
      if (actual !== full) throw new Error("Linked candidate directories are not supported.");
      return readdir(full, { withFileTypes: true });
    }).catch(error => {
      if (error.code === "ENOENT" && directory === folder) return [];
      throw error;
    });
    for (const entry of entries) {
      const relative = `${directory}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error("Linked candidate sources are not supported.");
      if (entry.isDirectory()) await visit(relative, depth + 1);
      else if (entry.isFile() && extension.test(relative)) {
        const file = path.join(root, relative);
        if (await realpath(file) !== file || (await stat(file)).size > 1_000_000 || result.length >= 5000)
          throw new Error("Candidate source exceeds verification constraints.");
        result.push(relative);
      }
    }
  }
  await visit(folder, 0);
  return result.sort();
}

/** Verify Legacy Wiring. */
export async function verifyLegacyWiring(target: string, contract: LegacyEntryPoints, bannedLibraries: string[], partial = false,
  reviewJava: ReadonlySet<string> = new Set(), obligations?: JavaObligations) {
  const entries = await Promise.all([
    candidateFiles(target, "backend/src/main/java", /\.java$/),
    candidateFiles(target, "web/src", /\.[cm]?[jt]sx?$/),
  ]);
  const [javaSources, webSources] = entries;
  const javaPaths = new Set(javaSources);
  const missingJava = contract.actions.filter(action => !javaPaths.has(action.java.file)).map(action => action.unit);
  const [java, typescript] = await Promise.all([
    checkJavaCallGraph(target, javaSources, contract.actions.map(action => action.java.key), bannedLibraries,
      Object.fromEntries(contract.actions.map(action => [action.java.key, action.api.route])), partial,
      obligations?.prerequisites, obligations?.proofs).then(result => {
      if (!partial || !reviewJava.size) return result;
      const unwired = result.unwired.filter(key => !reviewJava.has(key));
      return { ...result, unwired, passed: !result.invalid && !result.missing.length && !unwired.length && !result.forbidden.length };
    }),
    Promise.all(webSources.map(async file => ({ path: file, source: await readFile(path.join(target, file), "utf8") })))
      .then(files => checkTypescriptApiWiring(files, contract.screens, contract.actions.map(action => action.api), bannedLibraries, partial)),
  ]);
  const gates = {
    "java-call-graph": java.passed && !missingJava.length ? "passed" : "failed",
    "typescript-api-wiring": typescript.passed ? "passed" : "failed",
  } satisfies LegacyGateMetrics;
  const libraryScan = javaSources.length && webSources.length && !java.invalid && !typescript.invalidFiles.length ?
    [...new Set([...java.forbidden, ...typescript.bannedFound])].sort() : undefined;
  const webPaths = new Set(webSources);
  const presentClients = [...new Set(contract.actions.map(action => action.api.file).filter(file => webPaths.has(file)))];
  return { contractSha256: contract.sha256, gates, missingJava, java, typescript, libraryScan, presentClients };
}

/** Record Legacy Gate Verdict. */
export async function recordLegacyGateVerdict(runDir: string, contract: LegacyEntryPoints, planned: number,
  contextReady: number, inputGates: LegacyGateMetrics, missingInputs: string[], rules: LockedNfrRules, readyTwins: string[] = [],
  build?: EnterpriseBuild, traceability?: Awaited<ReturnType<typeof verifyLegacyTraceability>>,
  architecture?: Awaited<ReturnType<typeof verifyLegacyArchitecture>>,
  runtime?: Awaited<ReturnType<typeof verifyRuntimeParity>>, deployment?: Awaited<ReturnType<typeof verifyLegacyDeployment>>, assumedCount = 0,
  sourceOnly?: SourceOnlyEvidence, proofContext: DispatchProofContext = {}) {
  const bannedLibraries = rules.flatMap(rule => rule.banLegacyLibs);
  const review = await waveDispatchReview(runDir, contract, new Set(contract.actions.map(action => action.unit)), proofContext.profile);
  const obligations = bindJavaObligations(contract.actions, review, proofContext);
  const pdfInterfaceErrors = missingPdfInterface(contract.actions, review, proofContext);
  const wiring = await verifyLegacyWiring(path.join(runDir, "target"), contract, bannedLibraries, false, new Set(), obligations)
    .catch(() => ({ contractSha256: contract.sha256, error: "Candidate sources could not be verified.", gates: {
      "java-call-graph": "failed", "typescript-api-wiring": "failed",
    } } as const));
  const gates: LegacyGateMetrics = { ...inputGates, ...wiring.gates,
    ...(pdfInterfaceErrors.length && { "java-call-graph": "failed" }),
    ...(architecture && { architecture: architecture.passed ? "passed" : "failed" }),
    ...(runtime && { "runtime-evidence-integrity": runtime.passed ? "passed" : "failed" }),
    ...(deployment && { deployment: deployment.passed ? "passed" : "failed" }),
    ...(traceability && {
      "error-table-write-traceability": traceability.traceability ? "passed" : "failed",
      "validation-rule-diff": traceability.validation ? "passed" : "failed",
    }),
  };
  const forbiddenDependencies = build?.passed ? bannedLibraries.map(name => name.toLowerCase()).filter(name =>
    build.dependencies.some(dependency => {
      const value = dependency.toLowerCase();
      return value === name || value.split(/[./]/).some(part => part === name || part.startsWith(`${name}-`));
    })) : [];
  const libraryScan = build?.passed && "libraryScan" in wiring && wiring.libraryScan ?
    [...new Set([...wiring.libraryScan, ...forbiddenDependencies])].sort() : undefined;
  const nfr = await nfrVerdict(rules, { functional: deployment?.nfrFunctional ?? {}, readyTwins, libraryScan });
  const unmetNfrs = nfr.filter(row => sourceOnly ? !row.checks.bans || !row.checks.twin : !row.passed).length;
  const failures: string[] = [...pdfInterfaceErrors];
  if (build?.passed === false) failures.push(...build.failures);
  for (const [gate, result] of Object.entries(wiring.gates)) if (result !== "passed") failures.push(`${gate} failed.`);
  if ("java" in wiring) {
    failures.push(...wiring.missingJava.slice(0, 8).map(unit => `Missing Java entry point for work unit ${unit}.`),
      ...wiring.java.missing.slice(0, 8).map(key => `Missing Java endpoint: ${key}.` +
        javaProofDiagnostic(contract.actions.find(action => action.java.key === key), review)),
      ...wiring.java.unwired.slice(0, 8).map(key => `Unwired Java endpoint: ${key}.` +
        javaProofDiagnostic(contract.actions.find(action => action.java.key === key), review, wiring.java.unwiredReasons?.[key],
          wiring.java.missingPrerequisites?.filter(failure => failure.endpoint === key))),
      ...wiring.typescript.unwired.slice(0, 8).map(key => `Unwired screen: ${key.file}#${key.exportName}.`),
      ...wiring.typescript.fakeClient.slice(0, 8).map(key => `Invalid API client: ${key.file}#${key.exportName}.`));
  }
  if (forbiddenDependencies.length) failures.push(`Forbidden resolved dependencies: ${[...new Set(forbiddenDependencies)].join(", ")}.`);
  if (traceability?.invented.length) failures.push(...traceability.invented.slice(0, 12).map(rule =>
    `Untraced validation rule ${rule.predicate} on ${rule.field} at ${rule.source.path}:${rule.source.line}.`));
  for (const [index, row] of nfr.entries()) if (!row.checks.bans) {
    const matched = rules[index]!.banLegacyLibs.filter(name => libraryScan?.includes(name.toLowerCase()));
    failures.push(`NFR ${row.id} / library ban: ${matched.length ? `detected ${matched.join(", ")}` : "source or resolved dependency scan was incomplete"}.`);
  }
  if (architecture?.patchable) failures.push(...architecture.failures);
  if (deployment?.patchable) failures.push(...deployment.failures);
  const patchable = build !== undefined && failures.length > 0;
  if (deployment && !deployment.patchable) failures.push(...deployment.failures);
  if (runtime && !runtime.passed) failures.push("Independent business and UI evidence does not cover this run's candidate image.");
  if (architecture && !architecture.patchable) failures.push(...architecture.failures);
  if (traceability && !traceability.traceability)
    failures.push(`Traceability gate failed: ${traceability.coverage.unmapped.length} unmatched obligations, ${traceability.coverage.unscanned.length} unscanned files.`);
  if (traceability && !traceability.validation && !traceability.invented.length)
    failures.push("Independent validation-rule coverage is missing or incomplete.");
  for (const [index, row] of nfr.entries()) {
    if (!sourceOnly && !row.checks.evidence) failures.push(`NFR ${row.id} / functional evidence: no passing independent ${rules[index]!.verifier ?? "functional"} observation.`);
    if (!row.checks.twin) failures.push(`NFR ${row.id} / twin: ${rules[index]!.spec} is not ready.`);
  }
  await writeJson(path.join(runDir, "inventory", "wiring-verdict.json"), wiring);
  await writeJson(path.join(runDir, "inventory", "nfr-verdict.json"), nfr);
  if (traceability) await writeJson(path.join(runDir, "inventory", "traceability-verdict.json"), traceability);
  if (architecture) await writeJson(path.join(runDir, "inventory", "architecture-verdict.json"), architecture);
  if (runtime) await writeJson(path.join(runDir, "inventory", "runtime-evidence-verdict.json"), runtime);
  if (deployment) await writeJson(path.join(runDir, "inventory", "deployment-verdict.json"), deployment);
  const dispatchBlock = await dispatchPublicationBlock(runDir, contract);
  if (dispatchBlock) failures.push(dispatchBlock);
  const verdict = await legacyPublicationDecision(planned, contextReady, gates,
    missingInputs.length + unmetNfrs + Number(!build?.passed) + Number(dispatchBlock !== undefined),
    assumedCount, sourceOnly ? "source-only" : "full");
  await writeJson(path.join(runDir, "inventory", "gate-verdict.json"), {
    planned, contextReady, gates: { ...gates, ...sourceOnly?.gates }, missingInputs, unmetNfrs, build, forbiddenDependencies,
    entryPointContractSha256: contract.sha256, ...verdict, ...(sourceOnly && { sourceOnly }), ...(dispatchBlock && { dispatchBlock }),
    assumedCount,
  });
  return { failures, patchable, allowPublication: verdict.allow,
    allowParityPending: "allowParityPending" in verdict && verdict.allowParityPending };
}
