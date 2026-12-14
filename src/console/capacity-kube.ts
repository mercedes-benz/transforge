// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import { get } from "node:https";
import { isIP } from "node:net";
import { z } from "zod";

const mount = "/var/run/secrets/kubernetes.io/serviceaccount";
const namespace = z.string().max(63).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
const listPage = z.object({ metadata: z.object({ continue: z.string().max(8192).optional() }), items: z.array(z.unknown()).max(250) });
const limit = 16 * 1024 * 1024;

function request(hostname: string, port: number, path: string, ca: Buffer, token: string) {
  return new Promise<unknown>((resolve, reject) => {
    const req = get({ hostname, port, path, ca, headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000) }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new Error("Kubernetes capacity read unavailable."));
        return;
      }
      let bytes = 0;
      const chunks: Buffer[] = [];
      res.on("error", reject);
      res.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > limit) res.destroy(new Error("Kubernetes capacity response too large."));
        else chunks.push(chunk);
      });
      res.on("end", () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
  });
}

export function inClusterCapacity(env: NodeJS.ProcessEnv) {
  const host = env.KUBERNETES_SERVICE_HOST;
  const port = Number(env.KUBERNETES_SERVICE_PORT_HTTPS ?? env.KUBERNETES_SERVICE_PORT ?? "443");
  if (!host || !isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535) return;
  return async () => {
    const [ca, token, ownNamespace] = await Promise.all([
      readFile(`${mount}/ca.crt`), readFile(`${mount}/token`, "utf8"), readFile(`${mount}/namespace`, "utf8"),
    ]);
    const ns = namespace.parse(env.TF4_AGENT_NAMESPACE ?? ownNamespace.trim());
    async function list(path: string) {
      const items: unknown[] = [];
      const query = new URLSearchParams({ limit: "250" });
      for (let page = 0; page < 16; page++) {
        const result = listPage.parse(await request(host!, port, `${path}?${query}`, ca, token.trim()));
        items.push(...result.items);
        if (!result.metadata.continue) return items;
        query.set("continue", result.metadata.continue);
      }
      throw new Error("Kubernetes capacity list exceeded its page limit.");
    }
    const [nodes, pods, agents] = await Promise.all([list("/api/v1/nodes"), list(`/api/v1/namespaces/${ns}/pods`),
      list(`/apis/tf4.transforge.io/v1alpha1/namespaces/${ns}/agentruns`)]);
    return { namespace: ns, nodes, pods, agents };
  };
}
