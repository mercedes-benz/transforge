// Renders the optional AKS NATS JetStream cluster with one signed image, public user keys and a Secret-mounted route credential.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import YAML from "yaml";

const [image, worker, console_, routesSecret = "tf4-nats-routes"] = process.argv.slice(2);
if (!/^[a-z0-9]{5,50}\.azurecr\.io\/transforge4\/nats@sha256:[a-f0-9]{64}$/.test(image ?? ""))
  throw new Error("Expected the approved TF4 NATS image digest.");
const nkey = /^U[A-Z2-7]{55}$/;
if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(routesSecret)) throw new Error("Expected a valid Secret name for the cluster routes.");
if (!nkey.test(worker ?? "") || !nkey.test(console_ ?? "") || worker === console_)
  throw new Error("Expected distinct worker and console NATS user public keys.");
const resources = YAML.parseAllDocuments(readFileSync(new URL("nats.yaml", import.meta.url), "utf8")).map(doc => doc.toJS());
for (const resource of resources) resource.metadata.namespace = "transforge4";
const set = resources.find(resource => resource.kind === "StatefulSet");
set.spec.template.spec.containers[0].image = image;
const config = resources.find(resource => resource.kind === "ConfigMap");
set.spec.template.spec.volumes.find(volume => volume.name === "routes").secret.secretName = routesSecret;
config.data["nats.conf"] = config.data["nats.conf"].replace("WORKER_NKEY_PUBLIC", worker).replace("CONSOLE_NKEY_PUBLIC", console_);
process.stdout.write(YAML.stringify({ apiVersion: "v1", kind: "List", items: resources }));
