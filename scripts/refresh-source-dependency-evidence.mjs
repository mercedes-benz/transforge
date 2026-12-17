// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { copyrightLines, readEvidence } from "./dependency-license-evidence.mjs";

const [spdxFile, bomFile, noticesFile, moduleFile, linkedFile] = process.argv.slice(2);
if (!linkedFile) throw new Error("Expected SPDX JSON, BOM review JSON, Black Duck Notices text, Go download JSON stream, and linked module list");
const root = realpathSync(".");
const json = file => JSON.parse(readFileSync(file, "utf8"));
const spdx = json(spdxFile);
const { bom } = json(bomFile);
const byVersion = new Map(spdx.packages.flatMap(pkg => (pkg.externalRefs ?? [])
  .filter(ref => ref.referenceType === "Black" + "Duck-ComponentVersion").map(ref => [ref.referenceLocator, pkg])));
const modules = JSON.parse("[" + readFileSync(moduleFile, "utf8").trim().replace(/^}\s*\n\s*{/gm, "},{") + "]");
const linked = new Set(readFileSync(linkedFile, "utf8").split(/\s+/));
const extracted = new Map((spdx.hasExtractedLicensingInfos ?? []).map(license => [license.licenseId, license]));
const upstream = new Map();
const seen = new Set();
const goInputs = Object.fromEntries(["infra/aks/kubectl/go.mod", "infra/aks/kubectl/go.sum",
  "infra/aks/kubectl/main.go"].map(file =>
  [file, createHash("sha256").update(readFileSync(file)).digest("hex")]));

function ordered(values) {
  return [...new Set(values)].sort();
}

function readOrigins(text) {
  const body = /^Copyright Text:\s*\n([\s\S]*?)(?=^License Text:|$(?![\s\S]))/m.exec(text)?.[1];
  if (!body) throw new Error("Black Duck Notices report has no origin copyright section");
  const origins = new Map();
  let lines;
  for (const line of body.split("\n")) {
    if (!line.startsWith("\t")) {
      const key = /\s([\w-]+:\S+?)(?::\s+https?:\/\/\S+)?\s*$/.exec(line)?.[1];
      lines = key ? origins.get(key) ?? [] : undefined;
      if (key) origins.set(key, lines);
    } else if (lines && copyrightLines(line).length) lines.push(line.trim());
  }
  return origins;
}

const origins = readOrigins(readFileSync(noticesFile, "utf8").replaceAll("\r\n", "\n"));

function originCopyright(row) {
  return ordered(row.origins.flatMap(({ externalNamespace, externalId }) =>
    origins.get(`${externalNamespace}:${externalId}`) ?? []))
    .map(line => "Black Duck origin: " + line);
}

function localFiles(dir) {
  if (!dir || !existsSync(dir) || realpathSync(dir) !== dir) return [];
  return readEvidence(dir).filter(([name]) => !/^readme(?:[._-]|$)/i.test(name));
}

function localCopyright(files) {
  return ordered(files.flatMap(([name, contents]) =>
    copyrightLines(contents).map(line => `${name}: ${line}`)));
}

function record(row) {
  return byVersion.get(row.componentVersion?.split("/").at(-1));
}

function omitMajor(path) {
  return path.replace(/\/v[2-9][0-9]*$/, "");
}

function goMatch(row, name, version) {
  const project = name.toLowerCase();
  const commit = /[-.][0-9]{14}-([a-f0-9]+)(?:\+incompatible)?$/.exec(version)?.[1];
  return row.inputExternalIds.some(id => {
    const colon = id.indexOf(":");
    if (colon < 0) return false;
    const path = id.slice(0, colon).toLowerCase();
    let revision = id.slice(colon + 1);
    if (path !== project && project.startsWith(path + "/")) {
      const subdirectory = omitMajor(project).slice(path.length + 1) + "/";
      if (revision.startsWith(subdirectory)) revision = revision.slice(subdirectory.length);
      else if (omitMajor(project) !== path) return false;
    } else if (path !== project && omitMajor(project) !== path) return false;
    return version.replace(/\+incompatible$/, "") === revision.replace(/\+incompatible$/, "") ||
      (commit && /^[0-9a-f]+$/i.test(revision) && revision.startsWith(commit));
  });
}

function localLicense(files) {
  const body = files.filter(([name]) => /^(?:license|licence|copying)(?:[._-]|$)/i.test(name))
    .map(([, text]) => text.replace(/\s+/g, " "));
  const known = [
    ["Apache-2.0", /Apache License\s*,?\s+Version 2\.0/i],
    ["MIT", /Permission is hereby granted, free of charge, to any person obtaining a copy/i],
    ["ISC", /Permission to use, copy, modify, and\/or distribute this software for any purpose/i],
  ];
  return ordered(body.flatMap(text => {
    const licenses = known.filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
    if (/Redistribution and use in source and binary forms, with or without modification/i.test(text))
      licenses.push(/Neither the name|names of its contributors may (?:not )?be used/i.test(text) ? "BSD-3-Clause" : "BSD-2-Clause");
    return licenses;
  }));
}

const goEvidence = modules.map(({ Path: name, Version: version, Dir: dir, Error: error }) => {
  if (error || !name || !version || !dir) throw new Error(`Missing Go module source: ${name}@${version}`);
  const id = `${name}@${version}`;
  if (seen.has(id)) throw new Error(`Duplicate Go module ${id}`);
  seen.add(id);
  const matches = bom.filter(row => goMatch(row, name, version));
  const pkgs = matches.map(record).filter(Boolean);
  const files = localFiles(dir);
  const local = localLicense(files);
  const licenses = ordered(pkgs.map(pkg => pkg.licenseConcluded).filter(id => id && id !== "NOASSERTION").map(id => {
    if (extracted.get(id)?.name === "Expat License" && local.includes("MIT")) return "MIT";
    return id;
  }));
  const declared = local.length === 1 && !licenses.some(license => license.includes(local[0])) ? local[0]
    : licenses.length === 1 ? licenses[0] : local.length === 1 ? local[0] : "";
  if (!declared) throw new Error(`No unambiguous license for ${id} (origin: ${licenses.join(", ")}; local: ${local.join(", ")})`);
  const copyright = localCopyright(files);
  if (!matches.length || licenses.length !== 1 || !licenses.includes(declared))
    process.stderr.write(`Review Go evidence: ${id}; origin matches ${matches.length}; local ${local.join(", ")}; selected ${declared}\n`);
  for (const row of matches) upstream.set(row.componentVersion, id);
  return [id, declared, linked.has(id), copyright.length ? copyright : ordered(matches.flatMap(originCopyright))];
}).sort(([left], [right]) => left.localeCompare(right, "en"));

function npmIds(row) {
  return row.origins.filter(origin => origin.externalNamespace === "npmjs")
    .flatMap(origin => {
      const purl = origin.packageUrl;
      if (purl?.startsWith("pkg:npm/")) return [decodeURIComponent(purl.slice(8)).split("?")[0]];
      const id = origin.externalId ?? "";
      const slash = id.lastIndexOf("/");
      return slash > 0 ? [id.slice(0, slash) + "@" + id.slice(slash + 1)] : [];
    });
}

const npmOrigin = new Map();
for (const row of bom) for (const id of npmIds(row)) {
  npmOrigin.set(id, ordered([...(npmOrigin.get(id) ?? []), ...originCopyright(row)]));
}
const npmEvidence = new Map();
for (const lock of ["package-lock.json", "playbooks/assets/npm/vite-react18/package-lock.json"]) {
  for (const [path, entry] of Object.entries(json(lock).packages)) {
    if (!path) continue;
    if (!/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/)*node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(path) ||
        path.split("/").some(part => part === "." || part === "..")) throw new Error(`Invalid npm lockfile path: ${path}`);
    const id = `${entry.name ?? path.split("node_modules/").at(-1)}@${entry.version}`;
    const dir = resolve(root, dirname(lock), path);
    const files = localFiles(dir);
    const copyright = localCopyright(files);
    if (lock === "package-lock.json" && copyright.length) continue;
    const evidence = copyright.length ? copyright : npmOrigin.get(id) ?? [];
    if (evidence.length && (!npmEvidence.has(id) || copyright.length)) npmEvidence.set(id, evidence);
  }
}

for (const row of bom) if (!npmIds(row).length && !upstream.has(row.componentVersion))
  process.stderr.write(`No selected Go identity: ${row.componentName}@${row.componentVersionName} (${row.inputExternalIds.join(", ")})\n`);
const holder = "Merce" + "des-Benz Research and Development India Private Limited";
const lines = [
  `// SPDX-FileCopyrightText: Copyright (c) 2026 ${holder}`,
  "// SPDX-License-Identifier: EPL-2.0",
  "export const goInputs = " + JSON.stringify(goInputs, null, 2) + ";",
  "export const goEvidence = [",
  ...goEvidence.map(row => "  " + JSON.stringify(row) + ","),
  "];",
  "export const npmEvidence = {",
  ...[...npmEvidence.keys()].sort().map(id => "  " + JSON.stringify(id) + ": " + JSON.stringify(npmEvidence.get(id)) + ","),
  "};",
];
process.stdout.write(lines.join("\n") + "\n");
