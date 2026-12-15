// Implements legacy dispatch revision.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { frozenDispatchProofs, frozenJavaLoggingFindings, frozenStrutsPairs, frozenSvfForms } from "../checks/legacy-dispatch-pairs.ts";
import type { DispatchPrerequisite, JavaEndpointProof, PrerequisiteFailure } from "../checks/java-call-graph.ts";
import type { StrutsSelectorProfile } from "../checks/struts-selector-evidence.ts";
import { writeJson } from "./fsutil.ts";
import type { LegacyEntryPoints } from "./legacy-entry-points.ts";
import { entryHandler } from "./legacy-entry-points.ts";

/** Defines dispatch Revision File. */
export const dispatchRevisionFile = "receipts/dispatch-contract-revision.json";
/** Defines dispatch Parity Report. */
export const dispatchParityReport = "docs/dispatch-parity.md";
/** Defines svf Fidelity Report. */
export const svfFidelityReport = "docs/svf-report-fidelity.md";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Defines dispatch Revision Summary. */
export const dispatchRevisionSummary = z.object({
  revision: z.literal(1), sourceCommit: z.string().regex(/^[a-f0-9]{40}$/), sha256: hash, parentEntryPointSha256: hash,
  counts: z.strictObject({ invoked: count, reachableOnly: count, reviewRequired: count, dynamic: count, unmatched: count,
    unresolvedMappings: count, unread: count }),
});

type PairContract = Awaited<ReturnType<typeof frozenStrutsPairs>>;
type EntryPointBinding = { sourceCommit: string; sha256: string };
type FrozenObligations = Awaited<ReturnType<typeof frozenDispatchProofs>>;
/** Describes dispatch Proof Context. */
export type DispatchProofContext = { profile?: Parameters<typeof frozenDispatchProofs>[3]; pdf?: "/v1/render" };
/** Describes java Obligations. */
export type JavaObligations = { prerequisites: Record<string, DispatchPrerequisite[]>; proofs: Record<string, JavaEndpointProof> };
const inline = (value: string) => value.replace(/[^a-zA-Z0-9_.$:/#-]/g, "?");
const citation = z.object({ path: z.string().min(1), blob: z.string().regex(/^[a-f0-9]{40}$/), line: count.min(1) });
const pairReview = z.object({
  pairs: z.array(z.object({ id: hash, unit: z.string(), strutsPath: z.string(), method: z.string(), action: z.string(), owner: z.string(),
    configuration: citation, source: citation })),
  coverage: z.object({
    invoked: z.array(z.object({ id: hash })),
    reviewRequired: z.array(z.object({ id: hash, evidence: z.array(citation).min(1) })),
  }),
});

async function scopedEntryPoint(runDir: string, sourceCommit: string, sha256: string) {
  try {
    const scope = JSON.parse(await readFile(path.join(runDir, "inventory", "module-scope.json"), "utf8")) as {
      sourceCommit?: string; entryPointSha256?: string;
    };
    return scope.sourceCommit === sourceCommit && scope.entryPointSha256 === sha256;
  } catch { return false; }
}

/** Returns wave Dispatch Review. */
export async function waveDispatchReview(runDir: string, entryPoints: EntryPointBinding, completed: ReadonlySet<string>,
  profile?: Parameters<typeof frozenDispatchProofs>[3]) {
  const units = new Set<string>(), warnings: string[] = [], invoked = new Map<string, string[]>();
  const invokedPairs = new Map<string, z.infer<typeof pairReview>["pairs"]>();
  const raw = await readFile(path.join(runDir, dispatchRevisionFile), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const obligations: FrozenObligations = new Map();
  if (raw === undefined) return { units, warnings, invoked, obligations };
  const { sha256, ...payload } = JSON.parse(raw);
  const summary = dispatchRevisionSummary.parse({ ...payload, sha256 });
  if (summary.sourceCommit !== entryPoints.sourceCommit ||
      (summary.parentEntryPointSha256 !== entryPoints.sha256 && !await scopedEntryPoint(runDir, entryPoints.sourceCommit, entryPoints.sha256)) ||
      summary.sha256 !== digest(payload)) throw new Error("Frozen dispatch revision is not bound to the source and entry-point contract.");
  const { pairs, coverage } = pairReview.parse(payload.scanned);
  const byId = new Map(pairs.map(pair => [pair.id, pair]));
  const invokedUnits = new Set(coverage.invoked.map(({ id }) => byId.get(id)?.unit));
  if (invokedUnits.has(undefined) || byId.size !== pairs.length || coverage.invoked.length !== summary.counts.invoked ||
      coverage.reviewRequired.length !== summary.counts.reviewRequired) throw new Error("Invalid frozen dispatch classifications.");
  const siteText = (site: z.infer<typeof citation>) => `${inline(site.path)}:${site.line} (${site.blob})`;
  const label = (pair: typeof pairs[number]) => `(${inline(pair.strutsPath)}, ${inline(pair.method)})`;
  for (const { id } of coverage.invoked) {
    const pair = byId.get(id)!;
    if (!completed.has(pair.unit)) continue;
    const sites = invoked.get(pair.unit) ?? [];
    sites.push(`${label(pair)} at ${siteText(pair.source)}`);
    invoked.set(pair.unit, sites);
    const mapped = invokedPairs.get(pair.unit) ?? [];
    mapped.push(pair);
    invokedPairs.set(pair.unit, mapped);
  }
  for (const { id, evidence } of coverage.reviewRequired) {
    const pair = byId.get(id);
    if (!pair) throw new Error("Missing frozen review pair.");
    if (!completed.has(pair.unit)) continue;
    if (!invokedUnits.has(pair.unit)) units.add(pair.unit);
    const sites = [pair.configuration, pair.source, ...evidence].map(siteText);
    warnings.push(`Frozen dispatch pair ${label(pair)} is review-required; publication remains blocked. Legacy: ${[...new Set(sites)].join(", ")}.`);
  }
  const selected = [...invokedPairs.values()].flat();
  const scanned = profile && await frozenDispatchProofs(path.join(runDir, "source"), summary.sourceCommit, selected, profile);
  if (scanned) for (const [unit, pairs] of invokedPairs) {
    if (pairs.length !== 1) throw new Error("Cannot bind multiple frozen invoked selectors to one candidate endpoint.");
    obligations.set(unit, scanned.get(pairs[0]!.id)!);
  }
  return { units, warnings, invoked, obligations };
}

/** Bind Java Obligations. */
export function bindJavaObligations(actions: LegacyEntryPoints["actions"], review: Awaited<ReturnType<typeof waveDispatchReview>>,
  context: DispatchProofContext): JavaObligations {
  const obligations: JavaObligations = { prerequisites: {}, proofs: {} };
  for (const action of actions) {
    const row = review.obligations.get(action.unit);
    if (!row) continue;
    const key = entryHandler(action).key;
    if (row.prerequisites.length) obligations.prerequisites[key] = row.prerequisites;
    const proof = row.proof;
    if (!proof) continue;
    if (proof.kind === "void-form" || proof.kind === "session-only") obligations.proofs[key] = proof.kind;
    else if (proof.kind === "conditional-lock" && proof.table)
      obligations.proofs[key] = { kind: proof.kind, table: proof.table, keys: proof.keys ?? "review-required" };
    else if (proof.kind === "svf-pdf" && context.pdf) obligations.proofs[key] = { kind: proof.kind, endpoint: context.pdf };
  }
  return obligations;
}

/** Returns java Proof Diagnostic. */
export function javaProofDiagnostic(action: LegacyEntryPoints["actions"][number] | undefined,
  review: Awaited<ReturnType<typeof waveDispatchReview>>, reason?: string,
  prerequisiteFailures: Pick<PrerequisiteFailure, "id" | "table" | "reason" | "files" | "registrationMove">[] = []) {
  if (!action) return "";
  const row = review.obligations.get(action.unit);
  const proof = row?.proof;
  const legacy = review.invoked.get(action.unit)?.join("; ");
  const site = proof ? ` Command: ${inline(proof.source.path)}:${proof.source.line}.` : "";
  const claim = proof?.claim ? ` Frozen claim: ${inline(proof.claim.path)}:${proof.claim.line}–${proof.claim.endLine}.` : "";
  const keys = proof?.keys;
  const keyContract = keys ? ` Frozen keys: ${inline(proof.source.path)}:${keys.line}–${keys.endLine}. ` +
    `Require three claims on ${keys.tableId}, each keyed as category + "${keys.separator}" + the unmodified application date ` +
    `(${keys.dateGetter}()) + "${keys.separator}". Categories: ${keys.categories[0]}, ${keys.categories[1]}, ` +
    `and ${keys.categories[2]} if ${keys.companyGetter}() equals ${keys.company} case-insensitively, else ${keys.categories[3]}. ` +
    "Use three explicit short-circuit claim calls (e.g. return false if any !claim(tableId, key, owner) is true), not a loop " +
    "that keeps creating claims after a rejection. All three must permit success; fixed keys fail." :
    " Review-required: frozen claim keys could not be extracted.";
  const cited = legacy ? ` Legacy: ${legacy}.` : "";
  if (reason === "prerequisite") return (row?.prerequisites ?? []).flatMap(guard => {
    const failure = prerequisiteFailures.find(item => item.id === guard.id && item.table === guard.table);
    if (prerequisiteFailures.length && !failure) return [];
    const detail = {
      "unregistered-route": "No provable HandlerInterceptor registration covers this route. " + (failure?.registrationMove
        ? `Move it into the existing @Configuration schedule configuration class ${inline(failure.registrationMove[0])}, ` +
          `not ${inline(path.basename(failure.registrationMove[1]))}. Remove the misplaced registration from ${inline(failure.registrationMove[1])}.`
        : "Register it in an explicit @Configuration class implementing WebMvcConfigurer.") +
        ` In void addInterceptors(InterceptorRegistry registry), call registry.addInterceptor(interceptor).addPathPatterns("${action.api.route}") unconditionally.`,
      "unresolved-deny-path": "Review-required: unsupported preHandle return/deny structure or delegation with no traceable parameterized JdbcTemplate.queryForObject predicate.",
      "wrong-table": "The preHandle decision reaches a query on the wrong table.",
      "predicate-mismatch": "The bound query columns or constants differ from the frozen predicate.",
      "unparameterized-query": "Unparameterized queryForObject in the preHandle delegation.",
      "frozen-predicate-unresolved": "Review-required: the frozen predicate could not be extracted; no candidate guard can pass on table evidence alone.",
    }[failure?.reason ?? (guard.predicate === "review-required" ? "frozen-predicate-unresolved" : "unresolved-deny-path")];
    const criteria = guard.predicate === "review-required" ? "" :
      ` Bind "${guard.predicate.value}", "${guard.predicate.keyValue}" to SELECT COALESCE((SELECT ${guard.predicate.valueColumn} = ?` +
      ` FROM ${guard.table} WHERE ${guard.predicate.keyColumn} = ?), FALSE).`;
    const candidate = failure?.files[0] ? ` Candidate repair site: ${inline(failure.files[0])}.` : "";
    return [` Missing dispatch prerequisite: ${guard.table}.${candidate} ${detail}${criteria}` +
      ` Frozen dispatch: ${guard.table} (${inline(guard.source.path)}:${guard.source.line}). ${guard.id}: ${inline(guard.predicateSource.path)}:${guard.predicateSource.line}.`];
  }).join("") + cited;
  const missing = reason ?? proof?.kind;
  return (missing === "void-form" ? " Missing void-form proof: call void service.populate(form), assign query data to that form inside the service, then return the same form." :
    missing === "session-only" ? " Missing session-only proof: load the session-backed form, mutate it, and return that same form." :
    missing === "svf-pdf" ? " Missing svf-pdf-v1 proof: POST query-derived records as JSON to /v1/render and return its PDF bytes. " +
      "Use a traceable RestClient body(byte[].class) or toEntity(byte[].class).getBody() flow; plain record wrappers are supported." :
    missing === "conditional-lock" ? ` Missing conditional-lock proof: read ${proof?.table ?? "the mapped lock table"} by TABLE_ID and KEY, ` +
      `create a claim only if absent, and reject a claim owned by another user. Both response branches must use that decision.${claim}` +
      keyContract + " Use a claim(tableId, key, owner) helper with parameterized JdbcTemplate.queryForList(sql, String.class, tableId, key) " +
      "selecting dealer_code, an empty-list branch returning INSERT update count == 1, and otherwise return " +
      "owner.equalsIgnoreCase(owners.get(0)); String.equals does not reproduce the frozen behavior." :
    missing === "route" ? ` Expected a single method annotation such as @PostMapping("${action.api.route}") without a class-level @RequestMapping prefix.` :
    " Expected a mapped controller method that calls a service and returns a value derived from its data access, not a standalone constant or unrelated response.") + cited + site;
}

/** Returns missing Pdf Interface. */
export function missingPdfInterface(actions: LegacyEntryPoints["actions"], review: Awaited<ReturnType<typeof waveDispatchReview>>,
  context: DispatchProofContext) {
  if (context.pdf) return [];
  return actions.flatMap(action => review.obligations.get(action.unit)?.proof?.kind === "svf-pdf" ?
    [`No locked SVF PDF interface for ${entryHandler(action).key}. Expected a verified locked /v1/render PDF twin before proving the controller's query-to-request and response-byte flow. Legacy: ${review.invoked.get(action.unit)?.join("; ")}.`] : []);
}

/** Write Svf Fidelity Report. */
export async function writeSvfFidelityReport(runDir: string, sourceCommit: string, nfrRevisionSha256: string) {
  const { forms, reviewRequired } = await frozenSvfForms(path.join(runDir, "source"), sourceCommit);
  const site = (row: { path: string; line: number }) => inline(row.path) + ":" + row.line;
  const citations = (row: typeof forms[number]) => row.sites.map(site).join(", ");
  const report = [
    "# SVF report fidelity — DEFERRED", "",
    `Frozen source: ${inline(sourceCommit)} · NFR revision: ${inline(nfrRevisionSha256)}`, "",
    "The headless PDF twin tests the request interface, not report fidelity.", "",
    "## Form IDs without standalone templates in the frozen Git tree", "",
    ...forms.filter(row => row.template === "not-tracked").map(row => "- " + inline(row.id) + " — DEFERRED (" + citations(row) + ")"),
    "", "## Tracked templates not verified for fidelity", "",
    ...forms.filter(row => row.template === "tracked").map(row => "- " + inline(row.id) + " — DEFERRED (" + citations(row) + ")"),
    "", "## Dynamic forms or unread source", "",
    ...reviewRequired.map(row => "- " + site(row) + " — DEFERRED"),
    "",
  ];
  await mkdir(path.join(runDir, "docs"), { recursive: true });
  await writeFile(path.join(runDir, svfFidelityReport), report.join("\n"));
  return { forms, reviewRequired };
}

/** Returns dispatch Publication Block. */
export async function dispatchPublicationBlock(runDir: string, entryPoints: EntryPointBinding) {
  try {
    const raw = await readFile(path.join(runDir, dispatchRevisionFile), "utf8");
    const { sha256, ...payload } = JSON.parse(raw);
    const revision = dispatchRevisionSummary.parse({ ...payload, sha256 });
    if (revision.sourceCommit !== entryPoints.sourceCommit ||
        (revision.parentEntryPointSha256 !== entryPoints.sha256 && !await scopedEntryPoint(runDir, entryPoints.sourceCommit, entryPoints.sha256)) ||
        sha256 !== digest(payload)) return "Frozen dispatch revision is not bound to the source and entry-point contract.";
    const { reviewRequired, dynamic, unmatched, unresolvedMappings, unread } = revision.counts;
    if (reviewRequired || dynamic || unmatched || unresolvedMappings || unread)
      return `Frozen dispatch publication blocked: ${reviewRequired} review-required pairs, ${dynamic} dynamic references, ${unmatched} unmatched references, ${unresolvedMappings} unresolved mappings, ${unread} unread files.`;
    if (revision.counts.invoked || revision.counts.reachableOnly)
      return "Frozen dispatch publication blocked: invoked-pair and reachable-only deny/404 proofs are not verified.";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "Frozen dispatch revision could not be verified.";
  }
}

/** Record Dispatch Revision. */
export async function recordDispatchRevision(runDir: string, entryPoints: EntryPointBinding,
  actions: readonly { id: string; name: string }[], profile: StrutsSelectorProfile) {
  const source = path.join(runDir, "source");
  const [scanned, securityFindings] = await Promise.all([
    frozenStrutsPairs(source, entryPoints.sourceCommit, actions, profile),
    frozenJavaLoggingFindings(source, entryPoints.sourceCommit),
  ]);
  const coverage = scanned.coverage!;
  const { invoked, reachableOnly, reviewRequired, dynamicSelectors, unmatched } = coverage;
  const counts = { invoked: invoked.length, reachableOnly: reachableOnly.length, reviewRequired: reviewRequired.length,
    dynamic: dynamicSelectors.length, unmatched: unmatched.length, unresolvedMappings: scanned.unresolved.length, unread: scanned.unread.length };
  const payload = { revision: 1 as const, sourceCommit: scanned.sourceCommit, parentEntryPointSha256: entryPoints.sha256,
    profileSha256: digest(profile), counts, scanned };
  const summary = dispatchRevisionSummary.parse({ ...payload, sha256: digest(payload) });
  const file = path.join(runDir, dispatchRevisionFile), reportFile = path.join(runDir, dispatchParityReport);
  const existing = await readFile(file, "utf8").then(JSON.parse, (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const revision = { ...payload, sha256: summary.sha256 };
  if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(revision))
    throw new Error("Frozen dispatch contract revision differs from its recorded receipt.");
  await mkdir(path.dirname(reportFile), { recursive: true });
  await writeFile(reportFile, dispatchReport(summary, scanned, securityFindings));
  if (existing === undefined) await writeJson(file, revision);
  return summary;
}

function dispatchReport(summary: z.infer<typeof dispatchRevisionSummary>, scanned: PairContract,
  findings: Awaited<ReturnType<typeof frozenJavaLoggingFindings>>) {
  const coverage = scanned.coverage!;
  const pairs = new Map(scanned.pairs.map(pair => [pair.id, pair]));
  const pairLabel = (id: string) => {
    const pair = pairs.get(id)!;
    return inline(pair.strutsPath) + " — " + inline(pair.parameter) + "=" + inline(pair.method);
  };
  const site = ({ path, line }: { path: string; line: number }) => inline(path) + ":" + line;
  return [
    "# Frozen dispatch parity report", "",
    "Source commit: " + summary.sourceCommit + " · Contract revision " + summary.revision + " · SHA-256: " + summary.sha256, "",
    summary.counts.invoked + " invoked pairs require full parity proofs. This report does not certify a candidate.", "",
    "## Legacy attack surface — " + summary.counts.reachableOnly + " reachable-only pairs", "",
    "These pairs are not feature obligations. Each affected candidate action requires static deny/404 proof.", "",
    ...coverage.reachableOnly.map(id => "- " + pairLabel(id)),
    "", "## Publication review required — " + summary.counts.reviewRequired + " pairs", "",
    ...coverage.reviewRequired.map(({ id, evidence }) => "- " + pairLabel(id) + " (" + evidence.map(site).join(", ") + ")"),
    "", "### Dynamic references, unmatched references, and incomplete source", "",
    ...[...coverage.dynamicSelectors, ...coverage.unmatched].map(({ strutsPath, parameter, method, evidence }) =>
      "- " + site(evidence) + " — " + inline(strutsPath ?? "unknown path") + " · " + inline(parameter) + "=" + inline(method ?? "dynamic")),
    ...scanned.unresolved.map(({ unit, reason }) => "- " + inline(unit) + " — " + reason),
    ...scanned.unread.map(({ file }) => "- Unread: " + inline(file)),
    "", "## Legacy security findings", "",
    "Static findings do not imply live exposure. Before launching the legacy app for parity, suppress sensitive log output in the deployment configuration, without changing the frozen source. Do not replicate it in the candidate.", "",
    ...findings.map(finding => "- **" + (finding.category === "request parameter value" ? "Medium" : "High") +
      "** — logs a " + finding.category + " at " + site(finding) + " (blob " + finding.blob + ")."),
    ...findings.length ? [] : ["No sensitive Java logging sites were identified by the static scan."],
    "",
  ].join("\n");
}
