// Tests verify isolation kind.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const image = "node@sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e";

test("verification kind enforces default-deny egress with a narrow fixture exception",
  { skip: process.env.TF4_VERIFY_KIND !== "1", timeout: 150_000 }, async () => {
    const config = process.env.TF4_VERIFY_KUBECONFIG ?? path.join(homedir(), ".kube", "tf4-verify");
    const namespace = `tf4-isolation-${randomUUID().slice(0, 12)}`;
    async function kubectl(args: string[], input?: unknown) {
      const proc = run("kubectl", ["--kubeconfig", config, "--context", "kind-tf4-verify", ...args], { timeout: 125_000 });
      if (input !== undefined) proc.child.stdin?.end(JSON.stringify(input));
      return (await proc).stdout.trim();
    }
    const n = (args: string[], input?: unknown) => kubectl(["-n", namespace, ...args], input);
    const pod = (role: string) => ({
      apiVersion: "v1", kind: "Pod", metadata: { name: role, labels: { role } },
      spec: {
        automountServiceAccountToken: false, restartPolicy: "Never",
        securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, seccompProfile: { type: "RuntimeDefault" } },
        containers: [{ name: "fixture", image, command: ["node", "-e", role === "server" ?
          'require("node:http").createServer((_, res) => res.end("synthetic-ok")).listen(8080, "0.0.0.0")' :
          "setInterval(() => {},10000)"],
          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } },
          resources: { requests: { cpu: "25m", memory: "32Mi" }, limits: { cpu: "250m", memory: "128Mi" } },
        }],
      },
    });
    const policy = (name: string, podSelector: object, egress: object[]) => ({
      apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata: { name },
      spec: { podSelector, policyTypes: ["Egress"], egress },
    });
    await kubectl(["create", "namespace", namespace]);
    try {
      await n(["create", "-f", "-"], { apiVersion: "v1", kind: "List", items: [
        policy("deny-default", {}, []),
        policy("allow-fixture", { matchLabels: { role: "control" } },
          [{ to: [{ podSelector: { matchLabels: { role: "server" } } }], ports: [{ protocol: "TCP", port: 8080 }] }]),
        ...["server", "control", "denied"].map(pod),
      ] });
      await n(["wait", "--for=condition=Ready", "--timeout=100s", "pod/server", "pod/control", "pod/denied"]);
      const ip = await n(["get", "pod/server", "-o", "jsonpath={.status.podIP}"]);
      assert.match(ip, /^10\.245\.\d+\.\d+$/);
      const probe = (role: string) => n(["exec", role, "--", "node", "-e",
        'fetch(process.argv[1], {signal:AbortSignal.timeout(3000)}).then(r=>r.text()).then(console.log).catch(e=>{if(e.name!=="TimeoutError")throw e;console.log("blocked")})',
        `http://${ip}:8080/`]);
      const [control, denied] = await Promise.all([probe("control"), probe("denied")]);
      assert.deepEqual({ control, denied }, { control: "synthetic-ok", denied: "blocked" });
      console.log(`control: ${control}; denied: ${denied}`);
    } finally {
      await kubectl(["delete", "namespace", namespace, "--wait=false"]);
    }
  });
