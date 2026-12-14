// Generates the NATS cluster route credential file; the password is written to the file and never printed.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const [directory] = process.argv.slice(2);
if (!directory) throw new Error("Usage: node infra/aks/nats-route-secret.mjs <out-dir>");
const password = randomBytes(32).toString("base64url");
const peers = [0, 1, 2].map(index =>
  `  "nats://tf4-route:${password}@tf4-nats-${index}.tf4-nats-headless.transforge4.svc.cluster.local:6222"`);
const file = path.join(directory, "routes.conf");
mkdirSync(directory, { recursive: true, mode: 0o700 });
writeFileSync(file, `authorization {\n  user: tf4-route\n  password: "${password}"\n  timeout: 2\n}\nroutes = [\n${peers.join("\n")}\n]\n`, { flag: "wx", mode: 0o600 });
process.stdout.write(`${file}\n`);
