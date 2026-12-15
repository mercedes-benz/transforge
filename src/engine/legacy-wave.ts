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
import { backendGraph, verifyLegacyWiring } from "./legacy-wiring-stage.ts";
import { backendLayout, type BackendTarget } from "../playbook/target-stack.ts";
import { contractBackend, entryHandler } from "./legacy-entry-points.ts";

const proofFamilies = new Set(["prerequisite", "session-only", "void-form", "conditional-lock", "svf-pdf"]);
const csharpForm = "Declare the contracted [ApiController] class and Handle action with a single literal [HttpGet] route and return data from the injected service's Npgsql query.";
const javaForm = "Declare the contracted controller and handler with a single literal Spring route mapping and return data from the required service flow.";
const apiForm = "Export a client that fetches its literal route into a response local, checks if (!response.ok) throw new Error(...) before parsing, and returns the parsed response.";
const screenForm = "Export the contracted screen and call each required API client through a statically resolvable import on the screen's wired path.";

function buildForm(message: string, backend: BackendTarget) {
  if (backend === "aspnet-core") {
    if (/^NuGet (?:restore|offline|dependency)/.test(message))
      return "Declare resolvable NuGet packages in backend/Backend.csproj and keep backend/packages.lock.json in sync with the offline feed.";
    if (message.startsWith("Dependency trees")) return "Provide NuGet and npm manifests that resolve valid dependency trees.";
    if (message.startsWith("dotnet publish")) return "Compile the backend sources and publish Conversion.Backend.dll with dotnet publish.";
  }
  if (message.startsWith("Maven offline") || message.startsWith("Maven dependency"))
    return "Declare resolvable Maven dependencies in backend/pom.xml using versions present in the offline cache.";
  if (message.startsWith("npm installation") || message.startsWith("npm dependency") || message.startsWith("npm offline cache"))
    return "Keep web/package.json and its lockfile in sync with dependencies available to offline npm ci.";
  if (message.startsWith("Dependency trees"))
    return "Provide Maven and npm manifests that resolve valid dependency trees.";
  if (message.startsWith("Isolated"))
    return "Provide a candidate that packages in the isolated verifier; restore verifier availability if the build did not run.";
  return message.startsWith("npm build") ? "Compile the web sources with the existing npm build script." : backend === "aspnet-core" ?
    "Compile the backend sources and publish Conversion.Backend.dll with dotnet publish." :
    "Compile the backend sources offline and package an executable Spring Boot JAR.";
}

function architectureForm(message: string, backend: BackendTarget) {
  if (message.includes("standalone environment placeholder")) return message;
  const form = backend === "aspnet-core" ? (message.includes("forbids logging") ? "Log only non-sensitive metadata, without session IDs, tokens or request parameter values." :
    message.includes("forbids C# using") ? "Remove the forbidden using directive and use an approved API instead." :
    message.includes("forbids resolved dependency") ? "Remove or exclude the dependency from the resolved build tree." :
    message.includes("requires resolved dependency") ? "Declare the specified dependency in the build manifest so the resolver includes it." :
    message.includes("requires a used namespace") ? "Import the specified namespace and use it in production source." :
    "Supply the architecture contract, resolved dependency scan and readable C# sources and appsettings configuration.") : message.includes("forbids logging") ? "Log only non-sensitive metadata, without session IDs, tokens or request parameter values." :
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
  const backend = contractBackend(entryPoints);
  const ignored = entryPoints.actions.filter(action => review.units.has(action.unit));
  const ignoredRoutes = new Set(ignored.map(action => action.api.route));
  const actions = entryPoints.actions.filter(action => completed.has(action.unit) && !review.units.has(action.unit));
  const routes = new Set(actions.map(action => action.api.route));
  const screens = entryPoints.screens.filter(screen => completed.has(screen.unit) &&
    screen.requiredApi.every(api => ignoredRoutes.has(api.route) || routes.has(api.route)))
    .map(screen => ({ ...screen, requiredApi: screen.requiredApi.filter(api => !ignoredRoutes.has(api.route)) }));
  const obligations = bindJavaObligations(actions, review, context);
  const [wiring, structural] = await Promise.all([
    verifyLegacyWiring(target, { ...entryPoints, actions, screens }, banned, true, new Set(ignored.map(action => entryHandler(action).key)), obligations)
      .catch(() => undefined),
    verifyLegacyArchitecture(target, architecture, build, backend),
  ]);
  const graph = wiring && backendGraph(wiring);
  const { label, gate } = backendLayout[backend];
  const forbiddenDependencies = build.passed ? build.dependencies.filter(dependency =>
    banned.some(name => dependencyMatches(dependency, name.toLowerCase()))) : [];
  const diagnostics = [...build.passed ? [] : build.diagnostics ?? [], ...graph?.graph.diagnostics ?? []];
  const implicated = new Set([...diagnostics.map(item => item.file),
    ...graph?.graph.missingPrerequisites?.flatMap(failure => failure.files) ?? []]);
  if (!build.passed && build.failures.some(message => message.startsWith("Maven offline cache")))
    implicated.add("backend/pom.xml");
  if (!build.passed && build.failures.some(message => message.startsWith("npm offline cache"))) {
    implicated.add("web/package.json");
    implicated.add("web/package-lock.json");
  }
  const failedJava = new Set([...graph?.graph.unwired ?? [],
    ...graph?.graph.invalid ? [] : graph?.graph.missing ?? []]);
  for (const action of actions) if (failedJava.has(entryHandler(action).key)) implicated.add(entryHandler(action).file);
  const badClients = wiring?.typescript.fakeClient ?? [];
  const badScreens = wiring?.typescript.unwired ?? [];
  for (const item of [...badClients, ...badScreens]) implicated.add(item.file);
  for (const file of [...wiring?.typescript.invalidFiles ?? [], ...wiring?.typescript.forbidden ?? []])
    implicated.add(file.replace(/:\d+$/, ""));
  if (structural.failures.length) {
    implicated.add("backend/pom.xml");
    implicated.add("backend/src/main/resources/application.properties");
    for (const message of structural.failures) for (const [file] of message.matchAll(/(?:backend|web)\/[\w./-]+/g)) implicated.add(file);
  }
  const endpointFailures = await Promise.all((graph?.graph.unwired ?? []).map(async key => {
    const action = actions.find(candidate => entryHandler(candidate).key === key);
    const family = graph?.graph.unwiredReasons?.[key];
    const traces = graph?.graph.missingPrerequisites?.filter(failure => failure.endpoint === key);
    const targeted = Boolean(traces?.length && traces.every(trace => trace.registrationMove));
    const tracePaths = [...new Set(traces?.flatMap(trace => [...trace.registrationMove ?? [], ...trace.files]) ?? [])];
    const frozen = action && review.obligations.get(action.unit)?.proof?.source.path;
    const command = action && frozen && family && proofFamilies.has(family) &&
      await pinnedJavaRepairSite(target, entryHandler(action).file, frozen);
    const pinned = family === "prerequisite" ? tracePaths : command ? [command] : [];
    const proof = javaProofDiagnostic(action, review, family, traces);
    return { family, targeted, diagnostic: `Unwired ${label} endpoint: ${key}.` +
        (pinned.length ? ` Candidate repair files: ${pinned.join(", ")}.` : "") +
        (proof.trim() ? proof : ` Expected: ${form}`),
      pinned, files: [...pinned, ...tracePaths, ...action ? [entryHandler(action).file] : []] };
  }));
  const clientFailures = badClients.map(key => `Invalid API client: ${key.file}#${key.exportName}. Expected fetch("${key.route}") ` +
    `into a response local, then if (!response.ok) throw new Error("Request failed"); before return response.json().`);
  const clientRequirement = badClients.length ? `Each of the ${badClients.length} clients needs the HTTP response.ok error guard before parsing.` : "";
  const form = backend === "aspnet-core" ? csharpForm : javaForm;
  const javaGate = `${gate} failed. Expected: ${form}`;
  const apiGate = `typescript-api-wiring failed. Expected: ${apiForm} ${screenForm}`;
  const failures = [
    ...build.passed ? [] : build.failures.map(message => `${message} Expected: ${buildForm(message, backend)}`),
    ...diagnostics.map(item => `${item.message} Expected: valid source that compiles against the resolved dependencies without changing behavior.`),
    ...structural.failures.map(message => architectureForm(message, backend)),
    ...!wiring ? [`Candidate source wiring scan failed. Expected: readable, unlinked ${label} and TypeScript sources. ${form} ${apiForm} ${screenForm}`] : [
      ...wiring.gates[gate] !== "passed" ? [javaGate] : [],
      ...wiring.gates["typescript-api-wiring"] !== "passed" ? [apiGate] : [],
      ...graph!.missingUnits.map(unit => `Missing ${label} entry point for work unit ${unit}. Expected: ${form}`),
      ...graph!.graph.invalid ? [backend === "aspnet-core" ?
        "C# call graph could not analyze the candidate sources. Expected valid C# sources with unique fully qualified types." :
        "Java call graph could not analyze the candidate sources. Expected valid Java 17 sources with unique fully qualified types."] :
        graph!.graph.missing.map(key => {
          const action = actions.find(item => entryHandler(item).key === key);
          return `Missing ${label} endpoint: ${key}` +
            (action ? ` (file ${entryHandler(action).file}, route "${action.api.route}", client ${action.api.file}#${action.api.exportName})` : "") +
            `. Expected: ${form}` + javaProofDiagnostic(action, review, "route");
        }),
      ...endpointFailures.map(item => item.diagnostic),
      ...wiring.typescript.unwired.map(key => `Unwired screen: ${key.file}#${key.exportName}` +
        (key.requiredApi?.length ? ` (import ${key.requiredApi.map(api => `{ ${api.exportName} } from "../api/${path.posix.basename(api.file).replace(/\.ts$/, ".js")}"`).join(", ")})` : "") +
        `. Expected: ${screenForm}`),
      ...clientRequirement ? [clientRequirement, ...clientFailures] : [],
      ...wiring.typescript.invalidFiles.map(file => `Invalid TypeScript source: ${file}. Expected valid TypeScript/JSX syntax and statically resolvable candidate modules.`),
      ...wiring.typescript.forbidden.map(file => `Forbidden client source or import: ${file}. Use an approved statically resolved dependency and guarded same-origin API calls.`),
      ...[...graph!.graph.forbidden, ...wiring.typescript.bannedFound].map(name => `Forbidden source dependency: ${name}. Remove its imports and replace usage with approved APIs.`),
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
      (message !== javaGate || graph?.graph.invalid || graph?.graph.missing.length || graph?.missingUnits.length) &&
      (message !== apiGate || !badClients.length || badScreens.length || wiring?.typescript.invalidFiles.length || wiring?.typescript.forbidden.length));
    if (residual.length) proofRepairs.push({ family: "other", failures: residual,
      implicated: [...implicated].filter(file => !proofFiles.has(file) || residual.some(message => message.includes(file))) });
  }
  return { build, architecture: structural, wiring, failures, warnings: review.warnings, implicated: [...implicated],
    ...(proofRepairs.length && { proofRepairs }),
    ...(!build.passed && build.compilation?.length && { compilation: build.compilation }) };
}
