// Implements legacy dispatch pairs.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { DispatchPrerequisite, LockClaimKeys } from "./java-call-graph.ts";
import { withJavaSource } from "./java-source.ts";
import { z } from "zod";
import { scanSensitiveLogging } from "./sensitive-logging.ts";
import { selectorSource, strutsSelectorEvidence, type StrutsSelectorProfile } from "./struts-selector-evidence.ts";

const runner = fileURLToPath(new URL("./java/StrutsDispatch.java", import.meta.url));
const svfRunner = fileURLToPath(new URL("./java/SvfForms.java", import.meta.url));
const proofsRunner = fileURLToPath(new URL("./java/FrozenObligations.java", import.meta.url));
const objectId = /^[a-f0-9]{40}$/;
const qualified = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
const methodName = /^[A-Za-z_$][\w$]*$/;
const route = /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/;
const forwarding = /^(\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+)\.do\?([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)$/;
const xmlTags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!(?:[^"'[>]|"[^"]*"|'[^']*'|\[[\s\S]*?\])*?>|<action(?=\s)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
const attributes = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ordinal = z.string().regex(/^[1-9]\d*$/).transform(Number);
const resultRow = z.union([
  z.tuple([z.literal("M"), z.string().regex(qualified), z.string().regex(methodName), z.string().regex(qualified), ordinal, ordinal]),
  z.tuple([z.literal("U"), z.string().regex(qualified)]),
]);
const maxBytes = 80 * 1024 * 1024;
type Citation = { path: string; blob: string; line: number };
type Binding = { unit: string; strutsPath: string; configuration: Citation; parameter: string; action: string;
  method?: string; forwardedTo?: Citation & { strutsPath: string } };
const identifier = z.string().regex(methodName);
/** Defines dispatch Proof Profile. */
export const dispatchProofProfile = z.strictObject({
  dispatchMethod: identifier, commandExecutor: identifier, commandMethod: identifier, pdfMode: identifier,
  lockMethod: identifier, tableRead: identifier,
});
type ProofPair = { id: string; action: string; owner: string; method: string; source: Citation };
const obligationKind = z.enum(["svf-pdf", "conditional-lock", "void-form", "session-only"]);
type FrozenObligation = { proof?: { kind: z.infer<typeof obligationKind>; table?: string; source: Citation;
  keys?: LockClaimKeys & { line: number; endLine: number };
  claim?: Citation & { endLine: number } };
  prerequisites: (DispatchPrerequisite & { source: Citation; predicateSource: Citation })[] };

function program(bin: string, args: string[], cwd: string, input?: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(bin, args, { cwd, encoding: "buffer", maxBuffer: maxBytes, timeout: 90_000,
      env: { PATH: process.env.PATH, GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1" } },
    (error, stdout) => error ? reject(new Error("Frozen Struts dispatch " + bin + " step failed.")) : resolve(stdout));
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

function text(bytes: Uint8Array) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch {
    try { return new TextDecoder("shift_jis", { fatal: true }).decode(bytes); }
    catch { return undefined; }
  }
}

async function frozenFiles(root: string, sourceCommit: string, mappingFiles: ReadonlySet<string>, selectors: boolean) {
  if (!objectId.test(sourceCommit)) throw new Error("Invalid frozen dispatch source commit.");
  const tree = (await program("git", ["ls-tree", "-r", "-z", sourceCommit, "--"], root)).toString("utf8");
  const selected = tree.split("\0").flatMap(row => {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t([^\r\n\t]+)$/.exec(row);
    return match && (match[3]!.endsWith(".java") || mappingFiles.has(match[3]!) || selectors && selectorSource(match[3]!)) ?
      [{ file: match[3]!, blob: match[2]! }] : [];
  });
  if (selected.length > 12_000) throw new Error("Frozen dispatch source exceeds scan file limit.");
  const blobs = selected.length ? await program("git", ["cat-file", "--batch"], root,
    selected.map(({ blob }) => blob).join("\n") + "\n") : Buffer.alloc(0);
  let offset = 0;
  const sources = selected.map(({ file, blob }) => {
    const end = blobs.indexOf(10, offset);
    const size = end >= offset && new RegExp("^" + blob + " blob ([0-9]{1,7})$").exec(blobs.toString("ascii", offset, end));
    if (!size) throw new Error("Missing frozen dispatch blob.");
    const bytes = Number(size[1]);
    const next = end + bytes + 1;
    if (blobs[next] !== 10) throw new Error("Truncated frozen dispatch blob.");
    offset = next + 1;
    return { file, blob, text: text(blobs.subarray(end + 1, next)) };
  });
  if (offset !== blobs.length) throw new Error("Unexpected frozen dispatch blob data.");
  return sources;
}

/** Returns frozen Java Logging Findings. */
export async function frozenJavaLoggingFindings(root: string, sourceCommit: string) {
  const frozen = await frozenFiles(root, sourceCommit, new Set(), false);
  const java = frozen.flatMap(source => source.text === undefined ? [] : [{ ...source, text: source.text }]);
  return (await scanSensitiveLogging(root, java.map(source => source.text))).map(({ index, line, category }) => {
    const { file, blob } = java[index]!;
    return { path: file, blob, line, category };
  });
}

/** Returns frozen Dispatch Proofs. */
export async function frozenDispatchProofs(root: string, sourceCommit: string, pairs: readonly ProofPair[],
  profile: z.infer<typeof dispatchProofProfile>) {
  const result = new Map<string, FrozenObligation>();
  if (!pairs.length) return result;
  const java = (await frozenFiles(root, sourceCommit, new Set(), false)).filter(source => source.text);
  const files = new Map(java.map((row, index) => [row.file, { ...row, index: index + 1 }]));
  const requests = pairs.map(pair => {
    const source = files.get(pair.source.path);
    if (!/^[a-f0-9]{64}$/.test(pair.id) || result.has(pair.id) ||
        !qualified.test(pair.action) || !qualified.test(pair.owner) || !methodName.test(pair.method) ||
        source?.blob !== pair.source.blob || !Number.isSafeInteger(pair.source.line) || pair.source.line < 1)
      throw new Error("Invalid frozen proof citation.");
    result.set(pair.id, { prerequisites: [] });
    return [pair.id, pair.action, pair.owner, pair.method, pair.source.line, source.index].join("\t");
  });
  const settings = dispatchProofProfile.parse(profile);
  const body = java.map(row => Buffer.from(row.text!).toString("base64")).join("\n") + "\n\n" + requests.join("\n") + "\n";
  const output = (await withJavaSource(proofsRunner, ["FrozenDispatchPredicate.java", "FrozenClaimKeys.java"], source =>
    program("java", ["--source", "17", source, settings.dispatchMethod, settings.commandExecutor,
      settings.commandMethod, settings.pdfMode, settings.lockMethod, settings.tableRead], root, body))).toString("utf8");
  const tableName = z.string().regex(/^[A-Za-z_][A-Za-z_0-9]{0,62}$/);
  for (const line of output.split("\n").filter(Boolean)) {
    const cells = line.split("\t");
    const [mode, id, name, table, file, number] = z.tuple([z.enum(["G", "P"]), z.string(), z.string(), z.string(),
      ordinal, ordinal]).parse(cells.slice(0, 6));
    const obligation = result.get(id), entry = java[file - 1];
    if (!obligation || !entry) throw new Error("Invalid frozen obligation.");
    const source = { path: entry.file, blob: entry.blob, line: number };
    if (mode === "G") {
      const [criteria, predicateFile, predicateLine] = z.tuple([z.string(), ordinal, ordinal]).parse(cells.slice(6));
      const predicateEntry = java[predicateFile - 1];
      if (!predicateEntry) throw new Error("Invalid frozen predicate citation.");
      const literal = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
      const [keyColumn, keyValue, valueColumn, value] = criteria === "?" ? [] :
        z.tuple([tableName, literal, tableName, literal]).parse(criteria.split(","));
      obligation.prerequisites.push({
        id: z.string().regex(/^[\w.$]+#[\w$]+\/\d+$/).parse(name), table: tableName.parse(table), source,
        predicate: keyColumn && keyValue && valueColumn && value ? { keyColumn, keyValue, valueColumn, value } : "review-required",
        predicateSource: { path: predicateEntry.file, blob: predicateEntry.blob, line: predicateLine },
      });
    }
    else {
      const kind = obligationKind.parse(name);
      if (obligation.proof) throw new Error("Ambiguous frozen proof.");
      if (kind === "conditional-lock") {
        const [claimFile, start, endLine, rawKeys] = z.tuple([ordinal, ordinal, ordinal, z.string()]).parse(cells.slice(6));
        const helper = java[claimFile - 1];
        if (!helper || endLine < start) throw new Error("Invalid frozen claim citation.");
        obligation.proof = { kind, table: tableName.parse(table), source,
          claim: { path: helper.file, blob: helper.blob, line: start, endLine } };
        if (rawKeys !== "?") {
          const literal = z.string().regex(/^[\w-]{1,64}$/);
          const [tableId, dateGetter, companyGetter, company, first, second, sales, other, separator, line, endLine] =
            z.tuple([literal, identifier, identifier, literal, literal, literal, literal, literal,
              z.string().regex(/^[~|:_-]$/), ordinal, ordinal]).parse(rawKeys.split(","));
          obligation.proof.keys = { tableId, dateGetter, companyGetter, company, categories: [first, second, sales, other], separator, line, endLine };
        }
      } else obligation.proof = { kind, source };
    }
  }
  return result;
}

/** Returns frozen Svf Forms. */
export async function frozenSvfForms(root: string, sourceCommit: string) {
  const sources = await frozenFiles(root, sourceCommit, new Set(), false);
  const java = sources.filter(source => source.text?.includes("PRINT_PDF"));
  const unread = sources.filter(source => source.text === undefined).map(({ file, blob }) => ({ path: file, blob, line: 1 }));
  const tree = (await program("git", ["ls-tree", "-r", "-z", "--name-only", sourceCommit, "--"], root)).toString("utf8");
  const names = new Set(tree.split("\0").map(file => file.split("/").at(-1)));
  const output = java.length ? (await program("java", ["--source", "17", svfRunner], root,
    java.map(source => Buffer.from(source.text!).toString("base64")).join("\n") + "\n")).toString("utf8") : "";
  const rowSchema = z.tuple([ordinal, ordinal, z.string().regex(/^(?:[a-zA-Z0-9_-]{1,96}\.xml|\?)$/i)]);
  const formSites = new Map<string, Citation[]>(), reviewRequired: Citation[] = [...unread];
  for (const raw of output.split("\n").filter(Boolean)) {
    const [index, line, id] = rowSchema.parse(raw.split("\t"));
    const source = java[index - 1];
    if (!source) throw new Error("Invalid frozen SVF form citation.");
    const site = { path: source.file, blob: source.blob, line };
    if (id === "?") { reviewRequired.push(site); continue; }
    const sites = formSites.get(id) ?? [];
    sites.push(site);
    formSites.set(id, sites);
  }
  return { sourceCommit, forms: [...formSites].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([id, sites]) => ({ id, sites, template: names.has(id) ? "tracked" : "not-tracked" })), reviewRequired };
}

function mapping(source: string, path: string) {
  const matches = [...source.matchAll(xmlTags)].flatMap(tag => {
    if (!tag[1]) return [];
    const values = [...tag[1].matchAll(attributes)].map(row => [row[1]!, row[2] ?? row[3]!] as const);
    const attr = new Map(values);
    return attr.get("path") === path ? [{ attr, duplicate: values.length !== attr.size, line: source.slice(0, tag.index).split("\n").length }] : [];
  });
  if (matches.length !== 1 || matches[0]!.duplicate) return;
  const { attr, line } = matches[0]!;
  const parameter = attr.get("parameter"), action = attr.get("type"), forward = attr.get("forward");
  if (!forward && parameter && methodName.test(parameter) && action && qualified.test(action)) return { parameter, action, line };
  const target = forward && !parameter && !action && forwarding.exec(forward);
  if (target) return { forward: { path: target[1]!, parameter: target[2]!, method: target[3]! }, line };
}

/** Returns frozen Struts Pairs. */
export async function frozenStrutsPairs(root: string, sourceCommit: string, actions: readonly { id: string; name: string }[],
  selectors?: StrutsSelectorProfile) {
  const nodes = actions.map(({ id, name }) => {
    const marker = name.lastIndexOf("#");
    return { unit: id, file: name.slice(0, marker), strutsPath: name.slice(marker + 1) };
  }).sort((a, b) => a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0);
  if (new Set(nodes.map(node => node.unit)).size !== nodes.length) throw new Error("Duplicate frozen dispatch action unit.");
  const sources = await frozenFiles(root, sourceCommit, new Set(nodes.map(node => node.file)), selectors !== undefined);
  const byPath = new Map(sources.map(source => [source.file, source]));
  const unresolved: { unit: string; reason: string }[] = [];
  const parsed = nodes.flatMap(({ unit, file, strutsPath }) => {
    const source = byPath.get(file);
    const entry = source?.text !== undefined && route.test(strutsPath) && mapping(source.text, strutsPath);
    if (!entry) {
      unresolved.push({ unit, reason: "No unique literal Struts path, action class and method parameter." });
      return [];
    }
    return [{ unit, strutsPath, configuration: { path: file, blob: source.blob, line: entry.line }, entry }];
  });
  const bindings = parsed.flatMap<Binding>(({ entry, ...binding }) => {
    if (!entry.forward) return [{ ...binding, parameter: entry.parameter, action: entry.action }];
    const target = parsed.filter(row => row.strutsPath === entry.forward.path && row.entry.parameter === entry.forward.parameter);
    if (target.length !== 1 || !target[0]!.entry.action) {
      unresolved.push({ unit: binding.unit, reason: "No unique target for the frozen Struts forward." });
      return [];
    }
    return [{ ...binding, parameter: entry.forward.parameter, action: target[0]!.entry.action,
      method: entry.forward.method, forwardedTo: { ...target[0]!.configuration, strutsPath: target[0]!.strutsPath } }];
  });
  const java = sources.filter(({ file, text }) => file.endsWith(".java") && text !== undefined);
  const classes = [...new Set(bindings.map(binding => binding.action))].sort();
  const output = classes.length ? (await program("java", ["--source", "17", runner, ...classes], root,
    java.map(({ text }) => Buffer.from(text!).toString("base64")).join("\n") + "\n")).toString("utf8") : "";
  const byClass = new Map<string, { method: string; owner: string; source: Citation }[]>();
  for (const line of output.split("\n").filter(Boolean)) {
    const row = resultRow.parse(line.split("\t"));
    if (row[0] === "U") continue;
    const [, action, method, owner, file, lineNumber] = row;
    const citation = java[file - 1];
    if (!citation || !classes.includes(action)) throw new Error("Invalid frozen dispatch citation.");
    const list = byClass.get(action) ?? [];
    list.push({ method, owner, source: { path: citation.file, blob: citation.blob, line: lineNumber } });
    byClass.set(action, list);
  }
  const pairs = bindings.flatMap(({ method: selected, ...binding }) => {
    const methods = byClass.get(binding.action)?.filter(row => selected === undefined || row.method === selected);
    if (!methods?.length) {
      unresolved.push({ unit: binding.unit, reason: "No proven compatible public Struts dispatch methods." });
      return [];
    }
    return methods.map(method => ({ ...binding, ...method, id: createHash("sha256")
      .update(JSON.stringify([binding.unit, binding.strutsPath, binding.parameter, method.method])).digest("hex") }));
  });
  const unread = sources.filter(source => source.text === undefined).map(({ file, blob }) => ({ file, blob }));
  const coverage = selectors && strutsSelectorEvidence(pairs, sources.filter(({ file }) => selectorSource(file)), selectors);
  const payload = { version: 1 as const, sourceCommit, pairs, unresolved, unread, ...(coverage && { coverage }) };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}
