// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";
import { copyrightLines, readEvidence } from "./dependency-license-evidence.mjs";
import { exceptions } from "./npm-copyright-exceptions.mjs";
import { checkLicenseTexts } from "./npm-license-texts.mjs";
import { sourceDependencyNotices } from "./source-dependency-notices.mjs";

const packagePath = /^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/)*node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/;

function json(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageDirectory(root, path, optional) {
  if (!packagePath.test(path) || path.split("/").some(part => part === "." || part === "..")) {
    throw new Error(`Invalid dependency path in lockfile: ${JSON.stringify(path)}`);
  }
  const dir = join(root, path);
  try {
    if (realpathSync(dir) !== dir) throw new Error(`Symlinked dependency: ${path}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (optional) return undefined;
    throw new Error(`Missing installed dependency: ${path}; run npm ci`, { cause: error });
  }
  return dir;
}

function collectEntries(source, allowed = exceptions, installedScope = false) {
  const root = realpathSync(source);
  const lock = json(join(root, "package-lock.json"));
  if (![2, 3].includes(lock.lockfileVersion) || !lock.packages || typeof lock.packages !== "object") {
    throw new Error("Expected an npm lockfile with package entries");
  }
  const packages = new Map();
  const errors = new Set();
  for (const [path, record] of Object.entries(lock.packages)) {
    if (!path) continue;
    if (installedScope && record.optional &&
        [[record.os, "linux"], [record.cpu, "x64"], [record.libc, "glibc"]].some(([list, value]) =>
          list?.includes("!" + value) || (list?.some(item => !item.startsWith("!")) && !list.includes(value)))) continue;
    const dir = packageDirectory(root, path, record.optional === true);
    if (!dir) continue;
    const manifest = join(dir, "package.json");
    if (!lstatSync(manifest).isFile()) throw new Error(`Invalid package manifest: ${path}`);
    const { name, version, license } = json(manifest);
    const expectedName = record.name ?? path.split("node_modules/").at(-1);
    if (name !== expectedName || typeof version !== "string" || version !== record.version) {
      throw new Error(`Installed package does not match the lockfile: ${path}`);
    }
    const id = `${name}@${version}`;
    const declared = typeof license === "string" ? license.trim() : "";
    if (!declared || /^(?:UNLICENSED|UNKNOWN|NONE|NOASSERTION)$/i.test(declared)) {
      errors.add(`${id}: no declared license`);
    }
    const files = readEvidence(dir);
    const copyrights = [...new Set(files.flatMap(([, text]) => copyrightLines(text)))];
    const reason = Object.hasOwn(allowed, id) ? allowed[id] : undefined;
    if (!copyrights.length && !reason) errors.add(`${id}: no shipped copyright statement (${files.map(([name]) => name).join(", ") || "no notice files"})`);
    if (copyrights.length && reason) errors.add(`${id}: remove stale copyright exception`);
    const copyright = copyrights.length ? copyrights : [`Not found in the distribution: ${reason}`];
    const entry = [
      `=== ${id} ===`, `License: ${declared}`, "Copyright:",
      ...copyright,
      ...files.flatMap(([name, text]) => [`--- ${name} ---`, text.trimEnd()]),
    ].join("\n");
    const previous = packages.get(id);
    if (previous && previous.entry !== entry) errors.add(`${id}: conflicting evidence across installations`);
    packages.set(id, { id, declared, copyright, entry });
  }
  if (errors.size) throw new Error([...errors].sort().join("\n"));
  return [...packages.keys()].sort().map(id => packages.get(id));
}

export function collectNotices(source, allowed = exceptions) {
  return collectEntries(source, allowed).map(({ entry }) => entry);
}

function markdown(notices) {
  const cell = text => text.replace(/[&<>`|\\]/g, character => `&#${character.charCodeAt(0)};`);
  return [
    "<!-- Generated source dependency notices; see CONTRIBUTING.md for regeneration. -->",
    "<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Merce" +
      "des-Benz Research and Development India Private Limited -->",
    "<!-- SPDX-License-Identifier: EPL-2.0 -->",
    "# Third-party notices",
    "",
    "License and copyright evidence for the root npm lockfile, the Vite/React",
    "playbook lockfile, and the kubectl Go module. Platform-specific and development",
    "dependencies are included because their definitions ship in the source archive;",
    "they are not necessarily installed or linked into a release artifact.",
    "See [Third-party license texts](THIRD-PARTY-LICENSES.md) for the full standard terms",
    "and the [shipped license inventory](docs/shipped-license-inventory.md) for separate",
    "image and vendored component evidence.",
    "",
    "| Package | License | Source scope | Copyright evidence |",
    "| --- | --- | --- | --- |",
    ...notices.map(({ id, declared, scopes, copyright }) =>
      `| ${cell(id)} | ${cell(declared)} | ${scopes.map(cell).join("<br>")} | ${copyright.map(cell).join("<br>")} |`),
    "",
  ].join("\n");
}

if (process.argv[1] && relative(resolve(process.argv[1]), fileURLToPath(import.meta.url)) === "") {
  try {
    const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
    const full = process.argv[2] === "--markdown";
    const installed = collectEntries(root, exceptions, full);
    const notices = full ? sourceDependencyNotices(root, installed) : installed;
    checkLicenseTexts(root, notices.map(({ declared }) => declared));
    process.stdout.write(full ? markdown(notices) :
      `License notices for installed npm dependencies\n\n${notices.map(({ entry }) => entry).join("\n\n")}\n`);
    process.stderr.write(`Checked license and copyright evidence for ${notices.length} ${full ? "source dependency" : "npm package"} versions.\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
