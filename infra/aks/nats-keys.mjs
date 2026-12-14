// Generates the worker and console NATS user nkeys; seeds go to files and only public keys are printed.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { TextDecoder } from "node:util";
import { createUser } from "@nats-io/nkeys";

const [directory] = process.argv.slice(2);
if (!directory) throw new Error("Usage: node infra/aks/nats-keys.mjs <out-dir>");
mkdirSync(directory, { recursive: true, mode: 0o700 });
for (const name of ["worker", "console"]) {
  const pair = createUser();
  writeFileSync(path.join(directory, `${name}.nk`), new TextDecoder().decode(pair.getSeed()) + "\n", { flag: "wx", mode: 0o600 });
  process.stdout.write(`${name}=${pair.getPublicKey()}\n`);
  pair.clear();
}
