// Implements openmrs stagehand.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { randomInt } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { z } from "zod";
import { compareWorkflowEvidence } from "../images/shared/look-and-feel.mjs";
import { CrossplaneRunner } from "../src/agents/crossplane.ts";
import { createMatchedAccounts } from "./openmrs-browser-accounts.mjs";
import { clinicianWorkflow } from "./openmrs-browser-workflows.mjs";
import { measureRoleMatrix } from "./openmrs-role-matrix.mjs";

const kubectl = (args, input) => execFileSync("kubectl", ["--context", "kind-tf4", "-n", "tf4", ...args], { input, encoding: "utf8",
  stdio: ["pipe", "pipe", "ignore"] });
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const kindIp = container => z.ipv4().parse(docker("inspect", container, "--format", '{{(index .NetworkSettings.Networks "kind").IPAddress}}'));
/** Select Kind I Pv4 Gateway. */
export function selectKindIPv4Gateway(gateways) {
  const gateway = gateways.trim().split(/\s+/).find(value => z.ipv4().safeParse(value).success);
  if (!gateway) throw new Error("The kind Docker network has no IPv4 gateway.");
  return gateway;
}

/** Returns measure Clinical Browser. */
export async function measureClinicalBrowser({ runsRoot, runDir, targetPort, accounts, testIds, visualPolicy }) {
const bridge = selectKindIPv4Gateway(docker("network", "inspect", "kind", "--format", '{{range .IPAM.Config}}{{println .Gateway}}{{end}}'));
const runId = path.basename(runDir);
const build = path.join(runDir, "relay");
mkdirSync(build, { recursive: true });
copyFileSync(new URL("./openmrs-kind-relay.mjs", import.meta.url), path.join(build, "serve.mjs"));
writeFileSync(path.join(build, "routes.json"), JSON.stringify({
  legacy: { host: kindIp("tf4-openmrs-legacy"), port: 8080 },
  issuer: { host: kindIp("tf4-openmrs-keycloak"), port: 8080 },
  target: { host: bridge, port: targetPort },
}));
const secretName = `${runId}-credentials`;
kubectl(["create", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "Secret", metadata: { name: secretName },
  data: { TF4_WORKFLOW_USERNAME: Buffer.from(accounts.clinician.username).toString("base64"),
    TF4_WORKFLOW_PASSWORD: Buffer.from(accounts.clinician.password).toString("base64") } }));

const family = `TfParity${randomInt(100_000_000, 999_999_999)}`;
const runtime = "controller-browser";
const runner = new CrossplaneRunner({ runsRoot, runDir, runtime, secretName, images: { [runtime]: "tf4/agent-controller-browser:0.1.0" } });
try {
  const results = {};
  const evidence = {};
  for (const side of ["legacy", "target"]) {
    const result = await runner.execute({ label: side, runtime, controllerMode: "stagehand", vnc: process.env.TF4_BROWSER_VNC === "1", prompt: "Clinical browser fixture", budget: 1,
      copies: { build }, timeoutSeconds: 180, task: { validate: { build: { cmd: "node", args: ["-e", "0"] },
        serve: { cmd: "node", args: ["serve.mjs"], port: 18302 }, entry: "/actuator/health", scenarios: [] },
      control: { mode: "stagehand" }, workflow: { ...clinicianWorkflow(side, family, `TF4-${family}`, testIds),
        visualCheckpoints: visualPolicy?.checkpoints } } });
    evidence[side] = result.outputDir;
    results[side] = z.array(z.object({ id: z.string(), passed: z.boolean(), step: z.number().optional() }))
      .parse(JSON.parse(readFileSync(path.join(result.outputDir, "workflow.json"), "utf8")));
  }
  const passed = Object.entries(results).every(([side, checks]) =>
    checks.length === (side === "legacy" ? 5 : 4) && checks.every(check => check.passed));
  writeFileSync(path.join(runDir, "workflow.json"), JSON.stringify({ passed, results }, null, 2));
  const visual = visualPolicy && compareWorkflowEvidence(evidence, visualPolicy);
  if (visual) writeFileSync(path.join(runDir, "look-and-feel.json"), JSON.stringify({ ...visual,
    evidence: Object.fromEntries(Object.entries(evidence).map(([side, directory]) => [side, path.relative(runDir, directory)])),
  }, null, 2));
  return { passed, results, visual };
} finally {
  kubectl(["delete", "secret", secretName, "--ignore-not-found"]);
}
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const runsRoot = path.resolve("runs");
  const runId = `clinical-browser-${Date.now()}`;
  const runDir = path.join(runsRoot, runId);
  const legacyAdmin = process.env.OPENMRS_LEGACY_ADMIN_AUTH;
  const accounts = await createMatchedAccounts(legacyAdmin);
  const { passed, results } = await measureClinicalBrowser({ runsRoot, runDir, targetPort: 18302, accounts, testIds: undefined });
  const authorization = await measureRoleMatrix(legacyAdmin, accounts);
  writeFileSync(path.join(runDir, "authorization.json"), JSON.stringify(authorization, null, 2));
  process.stdout.write(`${runId}\n${JSON.stringify({ passed, results, authorization }, null, 2)}\n`);
  if (!passed || !authorization.passed) process.exitCode = 1;
}
