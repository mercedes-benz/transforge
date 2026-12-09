// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Resolver } from "node:dns/promises";
import { z } from "zod";

const egressHosts = z.record(z.string().regex(/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/), z.array(z.ipv4()).min(1));

export async function verifyAgentEgressDns(configuration: string | undefined,
  resolve = (host: string) => new Resolver({ timeout: 2000, tries: 2 }).resolve4(host)) {
  if (configuration === undefined) return;
  const entries = Object.entries(egressHosts.parse(JSON.parse(configuration)));
  if (!entries.length) throw new Error("Configured AgentRun egress requires at least one destination.");
  const answers = await Promise.all(entries.map(async ([host, approved]) => {
    const addresses = [...new Set(await resolve(host).catch(() => {
      throw new Error(`Could not resolve approved AgentRun destination ${host}.`);
    }))].sort();
    if (addresses.join(",") !== [...new Set(approved)].sort().join(","))
      throw new Error(`AgentRun egress DNS changed for ${host}; review the destination policy before dispatch.`);
    return [host, addresses] as const;
  }));
  return { resolvedAt: new Date().toISOString(), addresses: Object.fromEntries(answers) };
}
