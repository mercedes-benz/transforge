// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = file => readFileSync(path.join(root, file), "utf8");
const epl = "61616a4066701bc7888ad910de1633dbc55eb4d4d30d930feef55afb9492e33c";
const notices = [
  ["console/fonts/dm-sans-LICENSE.txt", "OFL-1.1", /SIL OPEN FONT LICENSE/i],
  ["console/fonts/manrope-LICENSE.txt", "OFL-1.1", /SIL OPEN FONT LICENSE/i],
  ["images/workspace-editor/ttyd-LICENSE.txt", "MIT", /Permission is hereby granted/],
];
const baseLicenses = {
  alpine: "Mixed: APK package notices", debian: "Mixed: Debian copyright files",
  node: "MIT (Node.js); bundled dependencies have separate notices",
  golang: "BSD-3-Clause (Go); base OS has separate notices",
  "eclipse-temurin": "GPL-2.0-only WITH Classpath-exception-2.0 (OpenJDK)",
  maven: "Apache-2.0 (Maven); OpenJDK and base OS have separate notices",
  "nginxinc/nginx-unprivileged": "BSD-2-Clause (NGINX); base OS has separate notices",
  postgres: "PostgreSQL (server); base OS has separate notices",
  "verdaccio/verdaccio": "MIT (Verdaccio); packages and base OS have separate notices",
  composer: "MIT (Composer); base OS has separate notices",
  ubuntu: "Mixed: Ubuntu copyright files",
  "mcr.microsoft.com/dotnet/sdk": "MIT (.NET SDK); base OS has separate notices",
  "mcr.microsoft.com/dotnet/aspnet": "MIT (ASP.NET Core runtime); base OS has separate notices",
};
const tools = [
  [/\bopenjdk-21-jdk-headless\b/, "OpenJDK", "GPL-2.0-only WITH Classpath-exception-2.0"],
  [/\bchromium\b/, "Chromium", "BSD-3-Clause and bundled component licenses"],
  [/\bpython3=/, "Python", "Python-2.0"],
  [/\bttyd=/, "ttyd", "MIT"],
  [/\bnpm install|upgrade-npm\.sh/, "npm CLI", "Artistic-2.0"],
  [/\btar@|upgrade-npm\.sh/, "node-tar", "ISC"],
  [/@openai\/codex@/, "Codex CLI", "Apache-2.0"],
  [/@anthropic-ai\/claude-code@/, "Claude Code", "Proprietary; review redistribution terms"],
  [/agent-browser@/, "agent-browser", "Apache-2.0"],
  [/pngjs@/, "pngjs", "MIT"],
  [/zod@/, "Zod", "MIT"],
  [/@browserbasehq\/stagehand@/, "Stagehand", "MIT"],
  [/playwright-core@/, "Playwright", "Apache-2.0"],
  [/github\.com\/regclient\/regclient/, "regctl", "Apache-2.0"],
  [/github\.com\/sigstore\/cosign/, "Cosign", "Apache-2.0"],
  [/\/out\/kubectl/, "kubectl", "Apache-2.0"],
  [/guava-\d/, "Guava", "Apache-2.0"],
  [/typescript@/, "TypeScript", "Apache-2.0"],
  [/apache-age-[\d.]+/, "Apache AGE", "Apache-2.0"],
  [/pgvector\/pgvector/, "pgvector", "PostgreSQL"],
  [/\/usr\/share\/dotnet/, ".NET SDK", "MIT"],
];
const salvageToolchains = [
  { component: "Vineflower", upstreamLicense: "Apache-2.0", delivery: "Operator-supplied JAR; SHA-256 checked before use",
    evidence: "https://github.com/Vineflower/vineflower/blob/master/LICENSE.md" },
  { component: "Liquibase schema parser", upstreamLicense: "EPL-2.0", delivery: "First-party code in schema-salvage; does not bundle Liquibase",
    evidence: "modules/salvage-java-decompiler/liquibase.py" },
];

export function installedImagePackages(reference, execute = execFileSync) {
  if (!/^[a-z0-9][a-z0-9._/:@-]{0,255}$/.test(reference))
    throw new Error("Expected a local image reference.");
  const call = args => execute("docker", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).trim();
  const id = call(["image", "inspect", "--format", "{{.Id}}", reference]);
  if (!/^sha256:[a-f0-9]{64}$/.test(id)) throw new Error("Expected the local image content ID.");
  const packages = call(["run", "--rm", "--pull=never", "--network=none", "--read-only",
    "--cap-drop=ALL", "--security-opt=no-new-privileges", "--entrypoint=/bin/sh", id, "-ec",
    'if command -v apk >/dev/null; then apk info -v; elif command -v dpkg-query >/dev/null; then dpkg-query -W -f=\'${binary:Package}\\t${Version}\\n\'; else exit 1; fi']);
  return { reference, id, osPackages: packages.split(/\r?\n/).filter(Boolean).sort() };
}

export function imageLicenseInventory(file, contents) {
  const instructions = contents.replace(/\\\r?\n\s*/g, " ").split(/\r?\n/);
  const externalImages = instructions.flatMap(line => [
    /^FROM\s+(?:--platform=\S+\s+)?(\S+)/.exec(line)?.[1], ...[...line.matchAll(/\bregctl image copy\s+(\S+)/g)].map(match => match[1]),
  ].filter(Boolean)).map(image => {
    const repository = image.split(/[:@]/, 1)[0];
    if (!/@sha256:[a-f0-9]{64}$/.test(image) || !Object.hasOwn(baseLicenses, repository))
      throw new Error(`Unreviewed image in ${file}: ${image}`);
    return { image, upstreamLicense: baseLicenses[repository] };
  });
  if (!externalImages.length) throw new Error(`Missing image base in ${file}`);
  const toolchains = tools.filter(([pattern]) => pattern.test(contents))
    .map(([, component, upstreamLicense]) => ({ component, upstreamLicense }));
  const installRecipes = instructions.filter(line =>
    /^RUN\s/.test(line) && /\b(?:install|upgrade|curl|wget|build|image copy|upgrade-npm\.sh|npm ci)\b/.test(line));
  return { file, externalImages, toolchains, installRecipes };
}

function verifyNotices() {
  const license = JSON.parse(source("package.json")).license;
  if (license !== "EPL-2.0" || createHash("sha256").update(source("LICENSE")).digest("hex") !== epl ||
      !source("THIRD-PARTY-NOTICES.md").includes("SPDX-License-Identifier: EPL-2.0"))
    throw new Error("Expected the reviewed EPL-2.0 distribution license and notices.");
  for (const [file, , marker] of notices) {
    if (!marker.test(source(file)) || !/copyright/i.test(source(file))) throw new Error(`Invalid notice: ${file}`);
  }
  const generated = execFileSync(process.execPath, ["scripts/npm-notices.mjs", "--markdown"], { cwd: root, encoding: "utf8" });
  if (generated !== source("THIRD-PARTY-NOTICES.md")) throw new Error("Root npm distribution notices are stale.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length % 2 || args.some((arg, i) => i % 2 === 0 && arg !== "--local-image"))
    throw new Error("Usage: shipped-license-inventory.mjs [--local-image IMAGE]...");
  verifyNotices();
  const files = execFileSync("git", ["ls-files", "-z", "--", "*Dockerfile", "*Dockerfile.*"], {
    cwd: root, encoding: "utf8",
  }).split("\0").filter(Boolean);
  const images = files.sort().map(file => imageLicenseInventory(file, source(file)));
  process.stdout.write(JSON.stringify({ license: "EPL-2.0", npmNotices: "THIRD-PARTY-NOTICES.md",
    vendoredNotices: notices.map(([file, license]) => ({ file, license })), images, salvageToolchains,
    localImagePackages: args.filter((_, i) => i % 2).map(image => installedImagePackages(image)) }, null, 2) + "\n");
  process.stderr.write(`Verified EPL-2.0 and distribution notices; inventoried ${images.length} image recipes.\n`);
}
