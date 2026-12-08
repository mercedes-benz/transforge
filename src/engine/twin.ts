// Implements twin.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { runDocumentation } from "../../modules/doc-runner/index.ts";
import { compileGate } from "../../modules/gate-compiler-static/index.ts";
import { buildSchemaGraph, PostgresGraph } from "../../modules/graph-domain-builder/index.ts";
import { decompileJava, extractLiquibase } from "../../modules/salvage-java-decompiler/index.ts";
import { compareApi, compareBrowser, parityLoop, responseProjection, type Twin } from "../../modules/twin-browser-api/index.ts";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { compareMutation, type Row } from "../../modules/twin-db-diff/index.ts";
import { clientAccessToken } from "../../modules/twin-iam-keycloak/index.ts";
import { defaultDatabaseUrl } from "../esb/dbos.ts";
import { writeJson } from "./fsutil.ts";

const exec = promisify(execFile);
const required = (key: string) => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required setting: ${key}.`);
  return value;
};

async function observeBrowser(origin: URL, condition: { text: string } | { selector: string }) {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)) throw new Error("The local twin browser requires loopback.");
  try {
    await exec("docker", ["run", "--rm", "--network", "host", "--entrypoint", "/bin/sh", "-e", "AGENT_BROWSER_ALLOWED_DOMAINS=127.0.0.1,localhost",
      "-e", "AGENT_BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage", "-e", "AGENT_BROWSER_DEFAULT_TIMEOUT=6000",
      "tf4/agent-validator-browser:0.1.0", "-ec", 'agent-browser open "$1"; shift; agent-browser wait "$@"; agent-browser close --all', "browser", origin.href,
      ...("selector" in condition ? [condition.selector] : ["--text", condition.text])],
      { timeout: 25_000, maxBuffer: 200_000 });
    return true;
  } catch { return false; }
}

/** Run Twin. */
export async function runTwin(input: { playbookFile: string; sourceRoot: string; targetRoot: string; runDir: string;
  artifact?: Parameters<typeof decompileJava>[0]; snapshot?(side: "legacy" | "target"): Promise<Row[]> }) {
  const playbook = await loadTwinPlaybook(input.playbookFile);
  const runId = path.basename(input.runDir);
  const receiptsDir = path.join(input.runDir, "receipts");
  await mkdir(receiptsDir, { recursive: true });
  if (input.artifact) await writeJson(path.join(input.runDir, "decompiler.json"), await decompileJava(input.artifact));
  const schema = await extractLiquibase(input.sourceRoot, playbook.salvage.liquibase);
  await writeJson(path.join(input.runDir, "liquibase.json"), schema);
  const graph = new PostgresGraph(defaultDatabaseUrl);
  const snapshot = buildSchemaGraph(schema);
  for (const test of playbook.api) {
    for (const side of ["legacy", "target"] as const)
      snapshot.nodes.push({ id: `${side}-api/${test.id}`, kind: `${side}-api`, name: `${test.method} ${typeof test.path === "string" ? test.path : test.path[side]}` });
    if (test.targetRole) {
      const role = `target-role/${test.targetRole}`;
      if (!snapshot.nodes.some(node => node.id === role)) snapshot.nodes.push({ id: role, kind: "target-role", name: test.targetRole });
      snapshot.links.push({ from: `target-api/${test.id}`, to: role, label: "PROTECTED_BY_ROLE" });
    }
  }
  await graph.save(runId, snapshot);
  const env = Object.fromEntries(["PATH", "HOME", "JAVA_HOME", "MAVEN_ARGS", "LANG", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"].flatMap(key =>
    process.env[key] ? [[key, process.env[key]]] : []));
  const gate = await compileGate(input.targetRoot, playbook.gate, env);
  await writeJson(path.join(input.runDir, "compiler.json"), gate);
  if (gate.some(check => !check.passed)) throw new Error("Static compiler gate failed; see compiler.json.");
  const twins = { legacy: { base: new URL(required(playbook.endpoints.legacy)) }, target: { base: new URL(required(playbook.endpoints.target)) } };
  const tokens = new Map<string, string>();
  const apiChecks = async () => {
    const results = [];
    for (const test of playbook.api) {
      const selected = { ...twins } as Record<keyof typeof twins, Twin>;
      if (test.legacyAuthorization) {
        selected.legacy = { ...selected.legacy, headers: { authorization: required(test.legacyAuthorization) } };
      }
      if (test.targetRole) {
        const client = playbook.iam.clients[test.targetRole];
        if (!client) throw new Error(`No fixture client configured for ${test.targetRole}.`);
        if (!tokens.has(test.targetRole))
          tokens.set(test.targetRole, await clientAccessToken(new URL(required(playbook.iam.issuer)), required(client.clientId), required(client.secret)));
        selected.target = { ...selected.target, headers: { authorization: `Bearer ${tokens.get(test.targetRole)}` } };
      }
      const bodyBySide = test.bodyEnvironment ? {
        legacy: JSON.parse(required(test.bodyEnvironment.legacy)) as unknown,
        target: JSON.parse(required(test.bodyEnvironment.target)) as unknown,
      } : undefined;
      results.push(await compareApi(selected, { ...test, bodyBySide, ...(test.compareFields.length || test.compareArrayCounts.length
        ? { compare: (body: unknown) => responseProjection(body, test.compareFields, test.compareArrayCounts) } : {}) }));
    }
    return results;
  };
  const results = await parityLoop(playbook.attempts, async () => {
    let api: Awaited<ReturnType<typeof apiChecks>> = [];
    const snapshotCheck = input.snapshot && await compareMutation({ id: "database-row-mutations", keys: ["key"], snapshot: input.snapshot,
      mutate: async () => { api = await apiChecks(); } });
    if (!snapshotCheck) api = await apiChecks();
    const browser = await Promise.all(playbook.browser.map(test => compareBrowser(twins, test, observeBrowser)));
    return [...api, ...browser, ...(snapshotCheck ? [snapshotCheck] : [])];
  }, playbook.stagnationWindow);
  await writeJson(path.join(input.runDir, "parity.json"), results);
  if (playbook.documentation) await runDocumentation({ ...playbook.documentation, runId, title: playbook.title, receiptsDir, graph,
    outputDir: path.join(input.runDir, "docs"), parity: { status: results.status, checks: results.rounds.at(-1) ?? [] } });
  return { ...results, checks: gate, graph: { nodes: snapshot.nodes.length, links: snapshot.links.length } };
}
