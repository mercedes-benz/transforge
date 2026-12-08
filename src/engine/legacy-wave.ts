// Implements legacy wave.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { dependencyMatches, verifyLegacyArchitecture } from "../checks/legacy-architecture.ts";
import type { EnterpriseBuild } from "../checks/verify-image-builder.ts";
import type { ArchitectureContract } from "../project/architecture.ts";
import { bindJavaObligations, javaProofDiagnostic, missingPdfInterface, waveDispatchReview, type DispatchProofContext } from "./legacy-dispatch-revision.ts";
import type { LegacyEntryPoints } from "./legacy-entry-points.ts";
import { pinnedJavaRepairSite } from "./legacy-slice-workspace.ts";
import type { WaveProofRepair } from "./legacy-wave-repair.ts";
import { verifyLegacyWiring } from "./legacy-wiring-stage.ts";

const proofFamilies = new Set(["prerequisite", "session-only", "void-form", "conditional-lock", "svf-pdf"]);
const javaForm = "Declare the contracted controller and handler with a single literal Spring route mapping and return data from the required service flow.";
const apiForm = "Export a client that fetches its literal route into a response local, checks if (!response.ok) throw new Error(...) before parsing, and returns the parsed response.";
const screenForm = "Export the contracted screen and call each required API client through a statically resolvable import on the screen's wired path.";

function buildForm(message: string) {
  if (message.startsWith("Maven offline") || message.startsWith("Maven dependency"))
    return "Declare resolvable Maven dependencies in backend/pom.xml using versions present in the offline cache.";
  if (message.startsWith("npm installation") || message.startsWith("npm dependency") || message.startsWith("npm offline cache"))
    return "Keep web/package.json and its lockfile in sync with dependencies available to offline npm ci.";
  if (message.startsWith("Dependency trees"))
    return "Provide Maven and npm manifests that resolve valid dependency trees.";
  if (message.startsWith("Isolated"))
    return "Provide a candidate that packages in the isolated verifier; restore verifier availability if the build did not run.";
  return message.startsWith("npm build") ? "Compile the web sources with the existing npm build script." :
    "Compile the backend sources offline and package an executable Spring Boot JAR.";
}

function architectureForm(message: string) {
  if (message.includes("standalone environment placeholder")) return message;
  const form = message.includes("forbids logging") ? "Log only non-sensitive metadata, without session IDs, tokens or request parameter values." :
    message.includes("forbids Java import") ? "Remove the forbidden import and use an approved API instead." :
    message.includes("forbids resolved dependency") ? "Remove or exclude the dependency from the resolved build tree." :
    message.includes("requires resolved dependency") ? "Declare the specified dependency in the build manifest so the resolver includes it." :
    message.includes("requires a used Java import") ? "Import the specified Java type and use it in production source." :
    "Supply the architecture contract, resolved dependency scan and readable Java and Spring application configuration.";
  return `${message} Expected: ${form}`;
}

/** Verify Legacy Wave. */
export async function verifyLegacyWave(target: string, entryPoints: LegacyEntryPoints, completed: ReadonlySet<string>,
  banned: string[], build: EnterpriseBuild, architecture?: ArchitectureContract, context: DispatchProofContext = {}) {
  const review = await waveDispatchReview(path.dirname(target), entryPoints, completed, context.profile);
  const ignored = entryPoints.actions.filter(action => review.units.has(action.unit));
  const ignoredRoutes = new Set(ignored.map(action => action.api.route));
  const actions = entryPoints.actions.filter(action => completed.has(action.unit) && !review.units.has(action.unit));
  const routes = new Set(actions.map(action => action.api.route));
  const screens = entryPoints.screens.filter(screen => completed.has(screen.unit) &&
    screen.requiredApi.every(api => ignoredRoutes.has(api.route) || routes.has(api.route)))
    .map(screen => ({ ...screen, requiredApi: screen.requiredApi.filter(api => !ignoredRoutes.has(api.route)) }));
  const obligations = bindJavaObligations(actions, review, context);
  const [wiring, structural] = await Promise.all([
    verifyLegacyWiring(target, { ...entryPoints, actions, screens }, banned, true, new Set(ignored.map(action => action.java.key)), obligations)
      .catch(() => undefined),
    verifyLegacyArchitecture(target, architecture, build),
  ]);
  const forbiddenDependencies = build.passed ? build.dependencies.filter(dependency =>
    banned.some(name => dependencyMatches(dependency, name.toLowerCase()))) : [];
  const diagnostics = [...build.passed ? [] : build.diagnostics ?? [], ...wiring?.java.diagnostics ?? []];
  const implicated = new Set([...diagnostics.map(item => item.file),
    ...wiring?.java.missingPrerequisites?.flatMap(failure => failure.files) ?? []]);
  if (!build.passed && build.failures.some(message => message.startsWith("Maven offline cache")))
    implicated.add("backend/pom.xml");
  if (!build.passed && build.failures.some(message => message.startsWith("npm offline cache"))) {
    implicated.add("web/package.json");
    implicated.add("web/package-lock.json");
  }
  const failedJava = new Set([...wiring?.java.unwired ?? [],
    ...wiring?.java.invalid ? [] : wiring?.java.missing ?? []]);
  for (const action of actions) if (failedJava.has(action.java.key)) implicated.add(action.java.file);
  const badClients = wiring?.typescript.fakeClient ?? [];
  const badScreens = wiring?.typescript.unwired ?? [];
  for (const item of [...badClients, ...badScreens]) implicated.add(item.file);
  for (const file of [...wiring?.typescript.invalidFiles ?? [], ...wiring?.typescript.forbidden ?? []])
    implicated.add(file.replace(/:\d+$/, ""));
  if (structural.failures.length && build.passed) {
    for (const message of structural.failures) for (const [file] of message.matchAll(/(?:backend|web)\/[\w./-]+/g)) implicated.add(file);
  }
  const endpointFailures = await Promise.all((wiring?.java.unwired ?? []).map(async key => {
    const action = actions.find(candidate => candidate.java.key === key);
    const family = wiring?.java.unwiredReasons?.[key];
    const traces = wiring?.java.missingPrerequisites?.filter(failure => failure.endpoint === key);
    const targeted = Boolean(traces?.length && traces.every(trace => trace.registrationMove));
    const tracePaths = [...new Set(traces?.flatMap(trace => [...trace.registrationMove ?? [], ...trace.files]) ?? [])];
    const frozen = action && review.obligations.get(action.unit)?.proof?.source.path;
    const command = action && frozen && family && proofFamilies.has(family) &&
      await pinnedJavaRepairSite(target, action.java.file, frozen);
    const pinned = family === "prerequisite" ? tracePaths : command ? [command] : [];
    const proof = javaProofDiagnostic(action, review, family, traces);
    return { family, targeted, diagnostic: `Unwired Java endpoint: ${key}.` +
        (pinned.length ? ` Candidate repair files: ${pinned.join(", ")}.` : "") +
        (proof.trim() ? proof : ` Expected: ${javaForm}`),
      pinned, files: [...pinned, ...tracePaths, ...action ? [action.java.file] : []] };
  }));
  const clientFailures = badClients.map(key => `Invalid API client: ${key.file}#${key.exportName}. Expected fetch("${key.route}") ` +
    `into a response local, then if (!response.ok) throw new Error("Request failed"); before return response.json().`);
  const clientRequirement = badClients.length ? `Each of the ${badClients.length} clients needs the HTTP response.ok error guard before parsing.` : "";
  const javaGate = `java-call-graph failed. Expected: ${javaForm}`;
  const apiGate = `typescript-api-wiring failed. Expected: ${apiForm} ${screenForm}`;
  const failures = [
    ...build.passed ? [] : build.failures.map(message => `${message} Expected: ${buildForm(message)}`),
    ...diagnostics.map(item => `${item.message} Expected: valid source that compiles against the resolved dependencies without changing behavior.`),
    ...structural.failures.map(architectureForm),
    ...!wiring ? [`Candidate source wiring scan failed. Expected: readable, unlinked Java and TypeScript sources. ${javaForm} ${apiForm} ${screenForm}`] : [
      ...wiring.gates["java-call-graph"] !== "passed" ? [javaGate] : [],
      ...wiring.gates["typescript-api-wiring"] !== "passed" ? [apiGate] : [],
      ...wiring.missingJava.map(unit => `Missing Java entry point for work unit ${unit}. Expected: ${javaForm}`),
      ...wiring.java.invalid ? ["Java call graph could not analyze the candidate sources. Expected valid Java 17 sources with unique fully qualified types."] :
        wiring.java.missing.map(key => `Missing Java endpoint: ${key}. Expected: ${javaForm}` +
          javaProofDiagnostic(actions.find(action => action.java.key === key), review, "route")),
      ...endpointFailures.map(item => item.diagnostic),
      ...wiring.typescript.unwired.map(key => `Unwired screen: ${key.file}#${key.exportName}. Expected: ${screenForm}`),
      ...clientRequirement ? [clientRequirement, ...clientFailures] : [],
      ...wiring.typescript.invalidFiles.map(file => `Invalid TypeScript source: ${file}. Expected valid TypeScript/JSX syntax and statically resolvable candidate modules.`),
      ...wiring.typescript.forbidden.map(file => `Forbidden client source or import: ${file}. Use an approved statically resolved dependency and guarded same-origin API calls.`),
      ...[...wiring.java.forbidden, ...wiring.typescript.bannedFound].map(name => `Forbidden source dependency: ${name}. Remove its imports and replace usage with approved APIs.`),
    ],
    ...forbiddenDependencies.map(name => `Forbidden resolved dependency: ${name}. Remove or exclude it from the resolved dependency tree.`),
    ...missingPdfInterface(actions, review, context),
  ];
  const grouped = new Map<string, WaveProofRepair>();
  for (const { family, targeted, diagnostic, files, pinned } of endpointFailures) {
    if (!family || !proofFamilies.has(family)) continue;
    const repair = grouped.get(family) ?? { family, failures: [], implicated: [], pinned, targeted };
    repair.targeted = repair.targeted && targeted;
    repair.pinned = repair.pinned?.length && pinned.length ? [...new Set([...repair.pinned, ...pinned])] : undefined;
    repair.failures.push(diagnostic);
    for (const file of files) if (!repair.implicated.includes(file)) repair.implicated.push(file);
    grouped.set(family, repair);
  }
  if (clientFailures.length) {
    const files = [...new Set(badClients.map(client => client.file))];
    const existing = new Set(wiring?.presentClients);
    grouped.set("api-client", { family: "api-client", failures: [clientRequirement, ...clientFailures],
      implicated: files, ...(files.every(file => existing.has(file)) && { pinned: files, targeted: true }) });
  }
  const proofRepairs = [...grouped.values()].sort((a, b) => a.family.localeCompare(b.family));
  if (proofRepairs.length) {
    const own = new Set(proofRepairs.flatMap(repair => repair.failures));
    const proofFiles = new Set(proofRepairs.flatMap(repair => repair.implicated));
    const residual = failures.filter(message => !own.has(message) &&
      (message !== javaGate || wiring?.java.invalid || wiring?.java.missing.length || wiring?.missingJava.length) &&
      (message !== apiGate || !badClients.length || badScreens.length || wiring?.typescript.invalidFiles.length || wiring?.typescript.forbidden.length));
    if (residual.length) proofRepairs.push({ family: "other", failures: residual,
      implicated: [...implicated].filter(file => !proofFiles.has(file) || residual.some(message => message.includes(file))) });
  }
  return { build, architecture: structural, wiring, failures, warnings: review.warnings, implicated: [...implicated],
    ...(proofRepairs.length && { proofRepairs }),
    ...(!build.passed && build.compilation?.length && { compilation: build.compilation }) };
}
