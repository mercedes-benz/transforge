// Implements legacy wiring stage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { legacyPublicationDecision, type LegacyGateMetrics } from "../../modules/decision-rules/index.ts";
import { executionPolicy } from "../config/env.ts";
import { checkCSharpCallGraph } from "../checks/csharp-call-graph.ts";
import { checkJavaCallGraph } from "../checks/java-call-graph.ts";
import { backendLayout } from "../playbook/target-stack.ts";
import type { verifyRuntimeParity } from "../checks/signed-runtime-evidence.ts";
import type { verifyLegacyDeployment } from "../checks/legacy-deployment.ts";
import type { verifyLegacyArchitecture } from "../checks/legacy-architecture.ts";
import type { verifyLegacyTraceability } from "../checks/legacy-traceability-gate.ts";
import { checkTypescriptApiWiring } from "../checks/typescript-api-wiring.ts";
import type { EnterpriseBuild } from "../checks/verify-image-builder.ts";
import { writeJson } from "./fsutil.ts";
import { bindJavaObligations, dispatchPublicationBlock, javaProofDiagnostic, missingPdfInterface, waveDispatchReview,
  type DispatchProofContext, type JavaObligations } from "./legacy-dispatch-revision.ts";
import { checkEmbeddedContent } from "../checks/embedded-content.ts";
import { deploymentDiagnostics } from "../checks/deployment-failure.ts";
import { renderParityDiff, screenDir } from "../checks/parity-diff.ts";
import { apiClientHint } from "./api-client-hint.ts";
import type { LegacyEntryPoints } from "./legacy-entry-points.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import { nfrVerdict } from "./nfr-verdict.ts";
import type { SourceOnlyEvidence } from "./source-only.ts";
import { csharpEndpointRepair } from "./legacy-csharp-repair.ts";
import { contractBackend, entryHandler } from "./legacy-entry-points.ts";

/** Starts every diagnostic that reports a runtime parity mismatch. */
export const parityDiagnosticPrefix = "Runtime parity against the legacy application failed";

async function candidateFiles(root: string, folder: string, extension: RegExp) {
  const result: string[] = [];
  const limits = executionPolicy().limits;
  let bytes = 0;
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
        if (await realpath(file) !== file) throw new Error("Linked candidate sources are not supported.");
        const size = (await stat(file)).size;
        bytes += size;
        if (size > Math.min(1_000_000, limits.fileBytes) || result.length >= Math.min(5000, limits.files) || bytes > limits.codeBytes)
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
  const backend = contractBackend(contract), layout = backendLayout[backend];
  const entries = await Promise.all([
    candidateFiles(target, layout.sources, layout.extension),
    candidateFiles(target, "web/src", /\.[cm]?[jt]sx?$/),
  ]);
  const [javaSources, webSources] = entries;
  const javaPaths = new Set(javaSources);
  const missingJava = contract.actions.filter(action => !javaPaths.has(entryHandler(action).file)).map(action => action.unit);
  const keys = contract.actions.map(action => entryHandler(action).key);
  const routes = Object.fromEntries(contract.actions.map(action => [entryHandler(action).key, action.api.route]));
  const reviewed = (result: Awaited<ReturnType<typeof checkJavaCallGraph>>) => {
    if (!partial || !reviewJava.size) return result;
    const unwired = result.unwired.filter(key => !reviewJava.has(key));
    return { ...result, unwired, passed: !result.invalid && !result.missing.length && !unwired.length && !result.forbidden.length };
  };
  const unsupported = Object.keys(obligations?.prerequisites ?? {}).length > 0 || Object.keys(obligations?.proofs ?? {}).length > 0;
  const [java, typescript] = await Promise.all([
    backend === "aspnet-core" ?
      (unsupported ? checkCSharpCallGraph(target, [], keys) : checkCSharpCallGraph(target, javaSources, keys, bannedLibraries, routes, partial)).then(reviewed) :
      checkJavaCallGraph(target, javaSources, keys, bannedLibraries, routes, partial, obligations?.prerequisites, obligations?.proofs).then(reviewed),
    Promise.all(webSources.map(async file => ({ path: file, source: await readFile(path.join(target, file), "utf8") })))
      .then(files => checkTypescriptApiWiring(files, contract.screens, contract.actions.map(action => action.api), bannedLibraries, partial)),
  ]);
  const gate = layout.gate;
  const gates = {
    [gate]: java.passed && !missingJava.length ? "passed" : "failed",
    "typescript-api-wiring": typescript.passed ? "passed" : "failed",
  } as Record<typeof gate | "typescript-api-wiring", "passed" | "failed">;
  const libraryScan = javaSources.length && webSources.length && !java.invalid && !typescript.invalidFiles.length ?
    [...new Set([...java.forbidden, ...typescript.bannedFound])].sort() : undefined;
  const webPaths = new Set(webSources);
  const presentClients = [...new Set(contract.actions.map(action => action.api.file).filter(file => webPaths.has(file)))];
  return backend === "aspnet-core" ? { contractSha256: contract.sha256, gates, missingCSharp: missingJava, csharp: java, typescript, libraryScan, presentClients } :
    { contractSha256: contract.sha256, gates, missingJava, java, typescript, libraryScan, presentClients };
}

/** Normalizes the backend call-graph result of either target. */
export function backendGraph(wiring: { java: Awaited<ReturnType<typeof checkJavaCallGraph>>; missingJava: string[] } |
  { csharp: Awaited<ReturnType<typeof checkJavaCallGraph>>; missingCSharp: string[] }) {
  return "csharp" in wiring ? { graph: wiring.csharp, missingUnits: wiring.missingCSharp, gate: "csharp-call-graph" as const, label: "C#" as const } :
    { graph: wiring.java, missingUnits: wiring.missingJava, gate: "java-call-graph" as const, label: "Java" as const };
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
    .catch((error: unknown) => ({ contractSha256: contract.sha256, error: `Candidate sources could not be verified: ${
      error instanceof Error ? error.message.replace(/\p{Cc}+/gu, " ").slice(0, 200) : "unknown error"}`, gates: {
      [backendLayout[contractBackend(contract)].gate]: "failed", "typescript-api-wiring": "failed",
    } as LegacyGateMetrics }));
  const embedded = await checkEmbeddedContent(runDir);
  const gates: LegacyGateMetrics = { ...inputGates, ...wiring.gates, "rendered-from-data": embedded.passed ? "passed" : "failed",
    ...(pdfInterfaceErrors.length && { [backendLayout[contractBackend(contract)].gate]: "failed" }),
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
  const diagnostics = [...architecture?.diagnostics ?? [], ...(build?.passed === false ? build.diagnostics ?? [] : [])];
  if (build?.passed === false) failures.push(...build.failures);
  for (const [gate, result] of Object.entries(wiring.gates)) if (result !== "passed") failures.push(`${gate} failed.`);
  if ("error" in wiring) failures.push(wiring.error);
  failures.push(...embedded.failures);
  diagnostics.push(...embedded.diagnostics);
  if ("java" in wiring || "csharp" in wiring) {
    const { graph, missingUnits, label } = backendGraph(wiring);
    const dotnet = label === "C#";
    diagnostics.push(...graph.diagnostics ?? []);
    if (graph.forbidden.length) failures.push(dotnet ?
      `Forbidden library usings in C# sources: ${[...new Set(graph.forbidden)].slice(0, 8).join(", ")}.` :
      `Forbidden library imports in Java sources: ${[...new Set(graph.forbidden)].slice(0, 8).join(", ")}.`);
    if (graph.invalid && !graph.missing.length && !graph.diagnostics?.length)
      failures.push(dotnet ? "The C# call-graph analysis could not complete: the analyzer returned invalid output for the candidate sources." :
        "The Java call-graph analysis could not complete: the analyzer failed or returned invalid output for the candidate sources.");
    failures.push(...missingUnits.slice(0, 8).map(unit => `Missing ${label} entry point for work unit ${unit}.`));
    for (const [kind, keys, reasons] of [["Missing", graph.missing, undefined], ["Unwired", graph.unwired, graph.unwiredReasons]] as const) {
      for (const key of keys.slice(0, 8)) {
        const action = contract.actions.find(item => entryHandler(item).key === key);
        const detail = `${kind} ${label} endpoint: ${key}.` + (dotnet ? "" : javaProofDiagnostic(action, review, reasons?.[key],
          reasons && graph.missingPrerequisites?.filter(failure => failure.endpoint === key)));
        if (action && dotnet) {
          const [fqcn] = key.split("#") as [string];
          const cls = fqcn.split(".").at(-1)!, ns = fqcn.slice(0, Math.max(0, fqcn.length - cls.length - 1));
          diagnostics.push({ file: entryHandler(action).file, message: csharpEndpointRepair(detail, entryHandler(action).file, ns, cls, action.api) });
        } else if (action) {
          const [fqcn, methodPart] = key.split("#") as [string, string];
          const cls = fqcn.split(".").at(-1)!;
          const pkg = fqcn.slice(0, Math.max(0, fqcn.length - cls.length - 1));
          const method = methodPart.split("/")[0]!;
          diagnostics.push({ file: entryHandler(action).file,
            message: `${detail} No extra auth predicate or legacy source is required. If ${entryHandler(action).file} already queries a Spring Data Repository (such as OwnerRepository or VetRepository), preserve that repository logic, its JPA entity return values (including nested collections and pagination), and its request parameters; otherwise edit ${entryHandler(action).file} (package ${pkg}) to declare: (1) @RestController public class ${cls} with final field 'private final ${cls}Service service;' and single-statement method '@GetMapping("${action.api.route}") public Object ${method}(@org.springframework.web.bind.annotation.RequestParam(required = false) String view) { return this.service.load(view); }' (do NOT add any other @GetMapping/@RequestMapping methods or @Controller classes); (2) package-private '@org.springframework.stereotype.Service class ${cls}Service' with 'private final org.springframework.jdbc.core.JdbcTemplate jdbc;' and method 'Object load(String view)' that reads, with JdbcTemplate or the existing Spring Data Repository, the persisted rows of the migrated tables this endpoint's frozen contract reads, and returns them in the shape of the response interface in /work/input/candidate/${action.api.file}; never return hard-coded, sample, or empty placeholder data; (3) package-private '@org.springframework.stereotype.Component class ${cls}Filter implements jakarta.servlet.Filter' that intercepts '/actuator/health', '/actuator/health/readiness', and '/actuator/health/liveness' (executes 'this.jdbc.queryForObject("SELECT 1", Integer.class);' and writes HTTP 200 application/json '{"status":"UP"}') and forwards any GET request where '!path.equals("/") && !path.startsWith("/api/") && !path.startsWith("/actuator/") && (!path.contains(".") || (path.endsWith(".html") && !path.equals("/index.html")))' via 'req.getRequestDispatcher("/index.html").forward(req, res)'.` });
          for (const appFile of missingUnits.length ? await candidateFiles(path.join(runDir, "target"), "backend/src/main/java", /Application\.java$/).catch(() => []) : []) {
            const appSource = await readFile(path.join(runDir, "target", appFile), "utf8").catch(() => "");
            const appPkg = /^package\s+([\w.]+);/m.exec(appSource)?.[1];
            if (pkg && !appSource.includes(pkg)) diagnostics.push({ file: appFile,
              message: `Ensure @SpringBootApplication in ${appFile} includes scanBasePackages = {${appPkg ? `"${appPkg}", ` : ""}"${pkg}"} so Spring scans ${fqcn}.` });
          }
        }
        failures.push(detail);
      }
    }
    for (const [message, rows] of [["Unwired screen", wiring.typescript.unwired],
      ["Invalid API client", wiring.typescript.fakeClient]] as const) {
      for (const { file, exportName } of rows.slice(0, 8)) {
        const screen = contract.screens.find(item => item.file === file && item.exportName === exportName);
        const apis = screen?.requiredApi.length ? screen.requiredApi : contract.actions.slice(0, 1).map(item => item.api);
        const apiMod = (api: { file: string }) => `../api/${path.posix.basename(api.file).replace(/\.ts$/, ".js")}`;
        const imports = apis.map(api => `{ ${api.exportName} } from "${apiMod(api)}"`).join(" and ");
        const extraApis = apis.length > 1 ? ` and wires ${apis.slice(1).map(api => `${api.exportName}()`).join(", ")} into its rendered JSX or form handlers` : "";
        const hint = message === "Unwired screen" && apis[0] ?
          ` No extra UI freeze or candidate context is needed: make ${exportName}() a self-contained zero-arg component in ${file} (do not import ./entity-list.js) that imports ${imports}, calls React.useEffect(() => { void ${apis[0].exportName}().then(setState); }, []) with const [state, setState] = React.useState<any>(null)${extraApis}. Keep or reproduce the screen's legacy layout from /work/input/contract/legacy-ui (page.html, styles.css, nodes.json) when present; otherwise render the API data as readable text and lists, not JSON.stringify. Preserve the screen's existing JSX structure, CSS classes, element IDs, and child components instead of replacing the layout with a generic placeholder.` : "";
        const client = message === "Invalid API client" ? contract.actions.find(item => item.api.file === file && item.api.exportName === exportName)?.api : undefined;
        const detail = `${message}: ${file}#${exportName}.${client ? apiClientHint(file, exportName, client.route) : hint}`;
        diagnostics.push({ file, message: detail });
        if (message === "Unwired screen") for (const api of apis) diagnostics.push({ file: api.file,
          message: `Keep ${api.exportName} exported in ${api.file} calling fetch("${api.route.replace(/^\//, "")}") so ${file} can import it from "${apiMod(api)}".` });
        failures.push(`${message}: ${file}#${exportName}.`);
      }
      if (message === "Unwired screen" && rows.length && await stat(path.join(runDir, "target", "web/src/main.ts")).catch(() => undefined)) {
        const imports = contract.screens.map(s => `${s.exportName} from "./screens/${path.posix.basename(s.file).replace(/\.tsx?$/, ".js")}"`).join(", ");
        diagnostics.push({ file: "web/src/main.ts",
          message: `Import the contracted screen components (${imports}) in web/src/main.ts and render the matching zero-arg screen component into document.getElementById("root") based on window.location.pathname. The web build (the package.json build script or a web/build.* script) must compile .tsx with --jsx react.` });
      }
    }
  }
  if (forbiddenDependencies.length) failures.push(`Forbidden resolved dependencies: ${[...new Set(forbiddenDependencies)].join(", ")}.`);
  for (const rule of traceability?.invented.slice(0, 12) ?? []) {
    const message = `Untraced validation rule ${rule.predicate} on ${rule.field} at ${rule.source.path}:${rule.source.line}.`;
    diagnostics.push({ file: rule.source.path, message });
    failures.push(message);
  }
  for (const [index, row] of nfr.entries()) if (!row.checks.bans) {
    const matched = rules[index]!.banLegacyLibs.filter(name => libraryScan?.includes(name.toLowerCase()));
    failures.push(`NFR ${row.id} / library ban: ${matched.length ? `detected ${matched.join(", ")}` : "source or resolved dependency scan was incomplete"}.`);
  }
  if (architecture?.patchable) failures.push(...architecture.failures);
  const staticFailureCount = failures.length;
  const buildBlocked = build?.passed === false ? build.blocked : undefined;
  const blocked = buildBlocked ? { message: buildBlocked } : deployment?.blocked && staticFailureCount === 0 ? deployment.blocked : undefined;
  if (deployment?.patchable) failures.push(...deployment.failures);
  diagnostics.push(...await deploymentDiagnostics(path.join(runDir, "target"), deployment?.stageFailure, contractBackend(contract)));
  const mismatch = runtime?.failure?.kind === "mismatch" ? runtime.failure.message : undefined;
  const patchable = build !== undefined && !blocked && (failures.length > 0 || mismatch !== undefined);
  if (deployment && !deployment.patchable && (!deployment.blocked || blocked)) failures.push(...deployment.failures);
  if (runtime && !runtime.passed) failures.push(`Independent business and UI evidence does not cover this run's candidate image${
    runtime.failure ? `: ${runtime.failure.kind}: ${runtime.failure.message}` : "."}`);
  if (mismatch !== undefined) {
    const named = contract.screens.filter(screen => mismatch.includes(screen.unit));
    const affected = named.length ? named : contract.screens;
    const files = new Set([...affected.map(screen => screen.file), ...affected.flatMap(screen => screen.requiredApi.map(api => api.file)),
      ...(named.length ? [] : contract.actions.map(action => action.api.file))]);
    const parityDiff = runtime?.failure?.diff;
    const anchor = /\bat (\/\S*) \(selector ([^)]+)\)/.exec(mismatch);
    const screenFiles = new Set(affected.map(screen => screen.file));
    for (const file of files) diagnostics.push({ file, message: `${parityDiagnosticPrefix}: ${mismatch} ` +
      "Change this file so the rendered screen and API response match the legacy application for the contracted flows." +
      (anchor && screenFiles.has(file) ? ` Render an element matching ${anchor[2]} around the screen's main content at ${anchor[1]}.` : "") +
      (parityDiff && screenFiles.has(file) ? `\n${renderParityDiff(parityDiff)}\nCompare with /work/input/contract/legacy-ui/${screenDir(parityDiff.screenId)}/page.html, styles.css and nodes.json.` : "") });
  }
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
  const dispatchBlock = sourceOnly && "java" in wiring && wiring.gates["java-call-graph"] === "passed" ?
    undefined : await dispatchPublicationBlock(runDir, contract);
  if (dispatchBlock) failures.push(dispatchBlock);
  const verdict = await legacyPublicationDecision(planned, contextReady, gates,
    missingInputs.length + unmetNfrs + Number(!build?.passed) + Number(dispatchBlock !== undefined),
    assumedCount, sourceOnly ? "source-only" : "full", contractBackend(contract));
  await writeJson(path.join(runDir, "inventory", "gate-verdict.json"), {
    planned, contextReady, gates: { ...gates, ...sourceOnly?.gates }, missingInputs, unmetNfrs, build, forbiddenDependencies,
    entryPointContractSha256: contract.sha256, ...verdict, ...(sourceOnly && { sourceOnly }), ...(dispatchBlock && { dispatchBlock }),
    assumedCount,
  });
  return { failures, patchable, allowPublication: verdict.allow,
    ...(blocked && { verificationBlocked: blocked.message }),
    ...(diagnostics.length && { diagnostics }),
    ...(build?.passed === false && build.compilation?.length && { compilation: build.compilation }),
    allowParityPending: "allowParityPending" in verdict && verdict.allowParityPending };
}
