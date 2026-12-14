// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { packPlaybook, resolvePlaybookPackage } from "../src/playbook/package.ts";

const [command, ...args] = process.argv.slice(2);
if (command === "pack" && args.length === 4 && (args[0] === "conversion" || args[0] === "twin")) {
  const [kind, entrypoint, agent, directory] = args;
  const { filename, bytes, sha256 } = await packPlaybook(process.cwd(), entrypoint!, kind, agent!);
  await writeFile(path.join(directory!, filename), bytes, { flag: "wx" });
  process.stdout.write(`${sha256}  ${filename}\n`);
} else if (command === "verify" && args.length === 3) {
  const [directory, id, digest] = args;
  const verified = await resolvePlaybookPackage(directory!, id!, digest!);
  process.stdout.write(`Verified ${verified.spec.id} (${verified.assets.length} assets).\n`);
} else {
  throw new Error("Usage: playbook-package pack <conversion|twin> <entrypoint> <agent> <output-dir> | verify <package-dir> <id> <trusted-sha256>");
}
