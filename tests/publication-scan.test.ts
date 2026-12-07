// Checks publication files for organization and deployment references.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { isInternalLicense } from "./internal-license.ts";

const identifiers = /\b(?:mercede[s]|daimle[r]|corpintr[a]|gh[e]|blackduc[k]|leani[x]|appmo[d][\w.]*|ar[l](?:\d+)?|sso-in[t]|acrtransforge[d]ev|rg-transforg[e]-dev|aks-transforg[e]4?-dev)\b|\bC\s+170\.[1]\b|\b[\w.-]+\.[j]p\b/i;
const uuid = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;
const exampleIds = new Set([
  "05a29f94-c0ed-11e2-94be-8c13b969e334", "8d6c993e-c2cc-11de-8d13-0010c6dffd0f",
  "67a71486-1a54-468f-ac3e-7091a9a79584", "00000000-0000-4000-8000-000000005089",
].map(value => value.replaceAll("-", "")));
const holder = /^(?:\s*(?:\/\/|#|--|\/\*|\*|<!--|\{\{!))?\s*SPDX-FileCopyrightText: Mercede[s]-Benz Research and Development India Private Limited\s*(?:-->|\*\/|\}\})?\s*$/;
const reuseHolder = /^SPDX-FileCopyrightText = "Mercede[s]-Benz Research and Development India Private Limited"$/;
const organization = "Mercede" + "s-Benz";
const githubOrg = "https://github.com/" + organization.toLowerCase();
const disclosureLink = "[Vulnerability Reporting Policy](https://www." + organization.toLowerCase() + ".com/en/whitehat/)";
const disclosureIntroduction = `It is the goal of ${organization} to offer its customers the best and most secure products such as connected cars and other services. ${organization} values the work of security researchers and whitehat hackers who spend time and effort helping us to achieve this goal.`;
const conductLink = `[Code of Conduct](${githubOrg}/.github/blob/main/CODE_OF_CONDUCT.md)`;
const issueLink = `[issue](${githubOrg}/transforge/issues)`;
const provider = `Provider: ${organization} Research and Development India Private Limited.`;
const institutionalLines: Record<string, readonly string[]> = {
  "SECURITY.md": [disclosureIntroduction],
  "README.md": [`See the ${conductLink}.`, provider],
  "CODE_OF_CONDUCT.md": [`The central ${conductLink}`],
  "CONTRIBUTING.md": [`Open an ${issueLink} for a defect,`],
};

function publicationLine(file: string, line: string) {
  if (institutionalLines[file]?.includes(line)) return "";
  return file === "SECURITY.md" ? line.replace(disclosureLink, "") : line;
}

function exportedFiles(root: string, dir = ""): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return exportedFiles(root, file);
    assert.ok(entry.isFile(), `Export contains a non-regular file: ${file}`);
    return [file];
  });
}

test("publication files contain no organization, deployment IP, or client identifier", () => {
  const root = process.env.TF4_PUBLICATION_ROOT;
  const files = new Set(root ? exportedFiles(root) :
    execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).split("\0"));
  const findings: string[] = [];
  for (const file of files) {
    const source = join(root ?? ".", file);
    if (!file || !existsSync(source)) continue;
    if (root) assert.doesNotMatch(file, /^(?:LICENSE\.md|LICENSES\/LicenseRef-MB-ISL-1\.0\.txt)$/);
    if (/^(?:LICENSE(?:$|S\/)|PROVIDER_INFORMATION\.md$)/.test(file) || (!root && isInternalLicense(file))) continue;
    if (root) assert.doesNotMatch(file, /(?:^|\/)(?:\.git(?:\/|$)|\.env(?!.*\.example$))|\.local$/);
    const raw = readFileSync(source);
    if (raw.includes(0)) continue;
    raw.toString("utf8").split("\n").forEach((line, index) => {
      if (holder.test(line) || (file === "REUSE.toml" && reuseHolder.test(line))) return;
      const invalidId = [...line.matchAll(uuid)].some(([id]) => !(/^projects\/openmrs[-.]|^tests\/publication-scan\.test\.ts$/.test(file) &&
        exampleIds.has(id.replaceAll("-", ""))) &&
        !(/^(?:src\/console\/vnc\.ts|tests\/vnc\.test\.ts)$/.test(file) && id.toLowerCase().replaceAll("-", "") === "258eafa5e91447da95cac5ab0dc85b11"));
      const address = /(?:https?:\/\/|["'\x60]|^\s*-\s*)(\d{1,3}(?:\.\d{1,3}){3})(?:[:/\s"'\x60]|$)/g;
      const deployedIp = [...line.matchAll(address)].some(([, ip]) => ip && isIPv4(ip) &&
        !/^(?:0\.0\.0\.0$|127\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/.test(ip));
      if (identifiers.test(publicationLine(file, line)) || deployedIp || invalidId) findings.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(findings, []);
});

test("only the exact disclosure link is allowed in the security policy", () => {
  assert.equal(identifiers.test(publicationLine("SECURITY.md", disclosureLink)), false);
  assert.equal(identifiers.test(publicationLine("README.md", disclosureLink)), true);
  assert.equal(identifiers.test(publicationLine("SECURITY.md", disclosureLink.replace("whitehat", "other"))), true);
  const unrelated = ["sso", "int.example"].join("-");
  assert.equal(identifiers.test(publicationLine("SECURITY.md", `${disclosureLink} ${unrelated}`)), true);
});

test("institutional documentation exceptions are limited to the exact line and file", () => {
  for (const [file, lines] of Object.entries(institutionalLines)) {
    for (const line of lines) {
      assert.equal(identifiers.test(publicationLine(file, line)), false);
      assert.equal(identifiers.test(publicationLine("docs/other.md", line)), true);
      assert.equal(identifiers.test(publicationLine(file, `${line} extra`)), true);
    }
  }
});
