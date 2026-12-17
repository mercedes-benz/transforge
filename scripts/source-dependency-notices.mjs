// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { goEvidence, goInputs, npmEvidence } from "./source-dependency-evidence.mjs";

export const playbookLock = "playbooks/assets/npm/vite-react18/package-lock.json";
const missing = "No copyright statement found in available evidence.";
const fallback = (evidence) => evidence?.length ? evidence : [missing];
const unsupported = /^(?:unknown|unlicensed|noassertion|none)$/i;
const newline = /[\r\n]/;

function npmLock(root, path) {
  const lock = JSON.parse(readFileSync(join(root, path), "utf8"));
  if (![2, 3].includes(lock.lockfileVersion) || !lock.packages || typeof lock.packages !== "object")
    throw new Error(`Expected an npm package lockfile: ${path}`);
  return Object.entries(lock.packages).filter(([name]) => name).map(([name, record]) => {
    const id = `${record.name ?? name.split("node_modules/").at(-1)}@${record.version}`;
    const declared = record.license?.trim();
    if (typeof record.version !== "string" || !declared || unsupported.test(declared))
      throw new Error(`Missing version or license for ${id} in ${path}`);
    return { id, declared, dev: record.dev === true, optional: record.optional === true };
  });
}

function scope(name, { dev, optional }) {
  return name + (dev ? " (dev" + (optional ? ", optional)" : ")") : optional ? " (optional)" : "");
}

export function sourceDependencyNotices(root, installed, evidence = { goEvidence, goInputs, npmEvidence }) {
  for (const [path, hash] of Object.entries(evidence.goInputs)) {
    if (createHash("sha256").update(readFileSync(join(root, path))).digest("hex") !== hash)
      throw new Error(`Refresh kubectl license evidence after changing ${path}`);
  }
  const notices = new Map();
  const npmInstalled = new Map(installed.map(row => [row.id, row]));
  for (const [path, name] of [["package-lock.json", "Root npm"], [playbookLock, "Vite/React playbook npm"]]) {
    for (const entry of npmLock(root, path)) {
      const { id, declared } = entry;
      const previous = notices.get(id);
      if (previous && previous.declared !== declared)
        throw new Error(`Conflicting license expressions for ${id}: ${previous.declared} and ${declared}`);
      const local = npmInstalled.get(id)?.copyright;
      const available = local?.filter(line => !line.startsWith("Not found in the distribution:"));
      const copyright = available?.length ? available : evidence.npmEvidence[id];
      const next = previous ?? { id, declared, scopes: [], copyright: copyright?.length ? copyright : fallback(local) };
      next.scopes.push(scope(name, entry));
      notices.set(id, next);
    }
  }
  for (const [id, declared, linked, copyright] of evidence.goEvidence) {
    if (notices.has(id) || newline.test(id) || !declared || unsupported.test(declared))
      throw new Error(`Invalid or duplicate kubectl license evidence: ${id}`);
    notices.set(id, { id, declared, scopes: [linked ? "kubectl build (Linux x64)" : "kubectl module graph only"],
      copyright: fallback(copyright) });
  }
  return [...notices.keys()].sort().map(id => {
    const row = notices.get(id);
    return { ...row, scopes: [...new Set(row.scopes)], copyright: row.copyright.filter(Boolean) };
  });
}
