// Renders the optional AKS npm proxy with one signed image and explicit uplink egress.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import process from "node:process";
import { URL } from "node:url";
import YAML from "yaml";

const [image, ...upstreamIps] = process.argv.slice(2);
if (!/^[a-z0-9]{5,50}\.azurecr\.io\/transforge4\/npm-proxy@sha256:[a-f0-9]{64}$/.test(image ?? ""))
  throw new Error("Expected the approved TF4 npm proxy image digest.");
if (!upstreamIps.length || upstreamIps.length > 64 || !upstreamIps.every(isIPv4))
  throw new Error("Specify the approved npm uplink IPv4 addresses.");
const resources = YAML.parseAllDocuments(readFileSync(new URL("npm-proxy.yaml", import.meta.url), "utf8")).map(doc => doc.toJS());
for (const resource of resources) resource.metadata.namespace = "transforge4";
const deployment = resources.find(resource => resource.kind === "Deployment");
deployment.spec.template.spec.containers[0].image = image;
const policy = resources.find(resource => resource.kind === "NetworkPolicy" && resource.metadata.name === "tf4-npm-proxy");
policy.spec.egress.push({ to: [...new Set(upstreamIps)].map(ip => ({ ipBlock: { cidr: ip + "/32" } })),
  ports: [{ protocol: "TCP", port: 443 }] });
process.stdout.write(YAML.stringify({ apiVersion: "v1", kind: "List", items: resources }));
