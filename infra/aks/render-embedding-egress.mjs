// Renders embedding egress from an approved Codex model policy.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { isIP } from "node:net";
import process from "node:process";

const runtimeLabel = "tf4.transforge.io/runtime";
const invalid = () => new Error("Expected a namespaced Codex egress policy allowing only TCP/443 to explicit host CIDRs.");
let source;
try {
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  source = JSON.parse(input);
} catch { throw invalid(); }
const namespace = source?.metadata?.namespace;
const spec = source?.spec;
if (source?.apiVersion !== "networking.k8s.io/v1" || source.kind !== "NetworkPolicy" ||
    typeof namespace !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(namespace) ||
    spec?.podSelector?.matchLabels?.[runtimeLabel] !== "codex" ||
    !Array.isArray(spec.policyTypes) || spec.policyTypes.length !== 1 || spec.policyTypes[0] !== "Egress" ||
    !Array.isArray(spec.egress) || spec.egress.length !== 1) throw invalid();

const { to, ports } = spec.egress[0] ?? {};
if (!Array.isArray(ports) || ports.length !== 1 || !ports[0] || Object.keys(ports[0]).length !== 2 ||
    ports[0].protocol !== "TCP" || ports[0].port !== 443 || !Array.isArray(to) || !to.length ||
    to.some(peer => {
      const cidr = peer?.ipBlock?.cidr;
      if (typeof cidr !== "string" || Object.keys(peer).length !== 1 || Object.keys(peer.ipBlock).length !== 1) return true;
      const [host, prefix, extra] = cidr.split("/");
      const family = isIP(host);
      return extra !== undefined || !family || prefix !== (family === 4 ? "32" : "128");
    })) throw invalid();

process.stdout.write(JSON.stringify({
  apiVersion: source.apiVersion, kind: source.kind, metadata: { name: "tf4-embedding-model-egress", namespace },
  spec: {
    podSelector: { matchLabels: { [runtimeLabel]: "embedding" } },
    policyTypes: ["Egress"], egress: [{ to, ports }],
  },
}));
