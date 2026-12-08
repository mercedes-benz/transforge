// Implements decision groups.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";
import { dependencyMatches } from "../checks/legacy-architecture.ts";
import type { readOperatorDecisionsReview } from "../engine/operator-decisions.ts";
import type { ArchitectureContract } from "../project/architecture.ts";
import { loadProject } from "../project/schema.ts";
import { containedFile } from "./artifacts.ts";
import { projectDefinition } from "./project-directory.ts";

const javaPrefix = z.string().regex(/^[\w$]+(?:\.[\w$]+)*$/).max(160);
const jarFamily = z.string().regex(/^[a-z0-9_.-]+$/).max(160);
const replacement = z.string().regex(/^[\w@+.*/-]+$/).max(500);
const disposition = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.enum(["keep", "drop"]) }),
  z.strictObject({ mode: z.literal("replace-with"), replacement }),
]);
const libraryMap = z.array(z.strictObject({
  match: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("package"), prefix: javaPrefix }),
    z.strictObject({ kind: z.literal("jar"), family: jarFamily }),
  ]),
  disposition, reason: z.string().trim().min(1).max(240),
})).max(300).refine(rows => new Set(rows.map(row => JSON.stringify(row.match))).size === rows.length);
type Review = NonNullable<Awaited<ReturnType<typeof readOperatorDecisionsReview>>>;
type Group = { kind: "exclusion" | "library"; label: string; members: string[]; reason?: string;
  disposition?: z.infer<typeof disposition>; assumption?: { mode: "assumed"; rule: string } };

const reasonByClass = new Map([
  ["generated-torque", "Generated Torque source; regenerate the required database behavior in the target."],
  ["generated", "Generated output; retain the source and reproduce required output in the target."],
  ["vendor", "Vendored copy; account for required dependencies separately rather than migrating this copy."],
  ["binary", "Binary artifact; migrate any required behavior or assets separately rather than copying this file."],
  ["resource", "Unassigned resource; exclude only if the target does not require it."],
  ["config", "Unassigned configuration; exclude only if all required settings are accounted for in the target."],
  ["test", "Unassigned legacy test or fixture; confirm its required coverage is accounted for separately."],
]);
const prefixMatches = (name: string, prefix: string) => name === prefix || name.startsWith(prefix + ".");
const jarName = (id: string) => id.split("/").at(-1)!.replace(/(?:-\d[\w.-]*)?\.jar$/i, "").toLowerCase();
const forbiddenDependency = (id: string, architecture?: ArchitectureContract) =>
  architecture?.forbiddenLibraries.find(name => dependencyMatches(id, name.toLowerCase()));
const forbiddenImport = (id: string, architecture?: ArchitectureContract) =>
  architecture?.forbiddenJavaImports.find(name => prefixMatches(id, name));
const required = (id: string, architecture?: ArchitectureContract) => architecture?.requirements.some(
  requirement => requirement.dependencies.some(name => name.toLowerCase() === id.toLowerCase()) ||
    requirement.javaImports.includes(id));
const topGlob = (file: string) => file.includes("/") ? file.split("/")[0]!.replace(/[?*[\]]/g, char => `[${char}]`) + "/**" : "*";
const packageGroup = (id: string) => id.split(".").slice(0, Math.min(2, Math.max(1, id.split(".").length - 1))).join(".");
const safeForForm = (id: string) => !/[\p{C}]/u.test(id);

/** Group Operator Decisions. */
export function groupOperatorDecisions(review: Review, rawMap: unknown, architecture?: ArchitectureContract, defaults = false) {
  const groups = new Map<string, Group>();
  const add = (row: Omit<Group, "members">, member: string) => {
    const key = JSON.stringify(row);
    if (!groups.has(key)) groups.set(key, { ...row, members: [] });
    groups.get(key)!.members.push(member);
  };
  const map = libraryMap.parse(rawMap).sort((a, b) =>
    (b.match.kind === "package" ? b.match.prefix.length : 0) - (a.match.kind === "package" ? a.match.prefix.length : 0));
  const classes = new Map(review.exclusionCandidates.map(row => [row.path, row.category]));
  for (const file of [...new Set(review.metrics.missingExclusions)].sort()) {
    if (!safeForForm(file) || file.length > 500 || /[\\:]/.test(file)) continue;
    const category = classes.get(file) ?? "unclassified";
    const label = `${category} · ${topGlob(file)}`;
    const reason = reasonByClass.get(category);
    add({ kind: "exclusion", label, reason, ...(!reason && defaults && {
      reason: "Unassigned in the frozen inventory; retain the source and do not copy it into the target.",
      assumption: { mode: "assumed", rule: `unassigned-path-exclude:${label.slice(0, 450)}` },
    }) }, file);
  }
  for (const id of [...new Set(review.metrics.missingLibraries)].sort()) {
    if (!replacement.safeParse(id).success) continue;
    const jar = /\.jar$/i.test(id);
    const family = jar ? jarName(id) : "";
    const rule = map.find(row => row.match.kind === "jar" ? jar && family === row.match.family :
      !jar && prefixMatches(id, row.match.prefix));
    const label = jar ? `${family} (JAR)` : `${rule?.match.kind === "package" ? rule.match.prefix : packageGroup(id)}.*`;
    const banned = jar ? forbiddenDependency(family, architecture) : forbiddenImport(id, architecture);
    const choice = rule?.disposition;
    const allowedReplacement = choice?.mode === "replace-with" && !forbiddenDependency(choice.replacement, architecture) &&
      !forbiddenImport(choice.replacement, architecture);
    const mustKeep = required(jar ? family : id, architecture);
    const proposal = banned ?
      (mustKeep ? {} : allowedReplacement ? { disposition: choice, reason: rule?.reason } :
        { disposition: { mode: "drop" as const }, reason: `Architecture forbids ${banned}; preserve any required behavior without this library.` }) :
      mustKeep ? { disposition: { mode: "keep" as const }, reason: "Required by the architecture contract." } :
        choice && (choice.mode !== "replace-with" || allowedReplacement) ? { disposition: choice, reason: rule.reason } : {};
    const fallback = !proposal.disposition && defaults && !banned ? {
      disposition: { mode: "keep" as const },
      reason: "Unmapped namespace or JAR family; retain pending independent verification.",
      assumption: { mode: "assumed" as const, rule: `unmapped-library-keep:${label.slice(0, 450)}` },
    } : {};
    add({ kind: "library", label, ...proposal, ...fallback }, id);
  }
  return [...groups.values()];
}

/** Returns operator Decision Groups. */
export async function operatorDecisionGroups(repo: string, review: Review, workflow?: { playbookId?: string; project?: string }, defaults = false) {
  const [file, project] = await Promise.all([
    workflow?.playbookId && containedFile(repo, `playbooks/${workflow.playbookId}.libraries.yaml`),
    workflow?.project && projectDefinition(repo, workflow.project),
  ]);
  const [map, architecture] = await Promise.all([
    file ? readFile(file, "utf8").then(text => parse(text, { maxAliasCount: 0 }) as unknown) : [],
    project ? loadProject(project).then(config => config.architecture) : undefined,
  ]);
  return groupOperatorDecisions(review, map, architecture, defaults);
}
