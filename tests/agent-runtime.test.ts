// Tests agent runtime.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";
import { agentRunManifest, agentRunName, CrossplaneRunner } from "../src/agents/crossplane.ts";
import { reconcileStaleAgentRuns } from "../src/console/reconcile.ts";
import { selectModel, usageFromEvents } from "../images/shared/contract.mjs";
import { codexTelemetry } from "../images/shared/codex-telemetry.mjs";
import { startTarget, targetEnv } from "../images/shared/target-process.mjs";
import { runBrowserWorkflow } from "../images/shared/browser-workflow.mjs";
import { once } from "node:events";
import path from "node:path";
import { tempDir } from "./helpers.ts";

const doc = (file: string) => parse(readFileSync(file, "utf8"));

test("long retry run IDs preserve distinct AgentRun names for each fork and turn", () => {
  const base = "project-with-a-long-name-1796396054485-retry";
  const names = [agentRunName(`${base}-first`, "001"), agentRunName(`${base}-first`, "002"), agentRunName(`${base}-second`, "001")];
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.every(name => name.length <= 40));
  assert.equal(agentRunName("test-run", "001"), "tf4-test-run-001");
});

test("startup cleanup cascades terminal and missing-workflow claims by UID without deleting live or paused claims", async () => {
  const make = (id: string, dir = `${id}/agent/001-test`, annotations?: Record<string, string>) => ({
    metadata: { name: `tf4-${id}-001`, uid: `uid-${id}`, annotations }, spec: { runDir: dir },
  });
  const terminal = ["success", "error", "cancelled", "exhausted"];
  const live = ["pending", "enqueued", "delayed", "suspended"];
  const claims = [...terminal, ...live, "untracked"].map(id => make(id));
  claims.push(make("invalid", "../invalid/agent/001-test"),
    make("paused", undefined, { "crossplane.io/paused": "true" }));
  const deleted: string[] = [];
  const control = async (args: string[], input?: string) => {
    if (args[1] === "get") return JSON.stringify({ items: claims });
    assert.equal(args[1], "delete");
    const id = args[3]?.match(/agentruns\/tf4-(\w+)-001$/)?.[1] ?? "";
    assert.deepEqual(JSON.parse(input!), {
      apiVersion: "v1", kind: "DeleteOptions", propagationPolicy: "Foreground", preconditions: { uid: `uid-${id}` },
    });
    deleted.push(id);
    return "";
  };
  const workflows = async (ids: string[]) => {
    assert.deepEqual(ids, [...terminal, ...live, "untracked"]);
    return ["SUCCESS", "ERROR", "CANCELLED", "MAX_RECOVERY_ATTEMPTS_EXCEEDED", "PENDING", "ENQUEUED", "DELAYED", "SUSPENDED"]
      .map((status, i) => ({ workflowID: ids[i]!, status }));
  };
  assert.deepEqual(await reconcileStaleAgentRuns(control, workflows), { scanned: 11, terminal: 4, missing: 1, deleted: 5 });
  assert.deepEqual(deleted, [...terminal, "untracked"]);
  deleted.length = 0;
  await assert.rejects(reconcileStaleAgentRuns(control, async () => { throw new Error("DBOS unavailable"); }), /DBOS unavailable/);
  assert.deepEqual(deleted, []);
});

test("the runner deletes the AgentRun after collecting its result and preserves local evidence", async () => {
  const runsRoot = tempDir("agent-cleanup");
  const runDir = path.join(runsRoot, "test-run");
  const turnDir = path.join(runDir, "agent/001-test");
  const usage = { input: 10, cached: 0, output: 2 };
  const result = { status: "succeeded", summary: "done" };
  const lifecycle: string[] = [];
  const runner = new CrossplaneRunner({ runsRoot, runDir, runtime: "fake", images: { fake: "tf4/agent-fake:0.1.0" } }, async args => {
    lifecycle.push(args[0]!);
    if (args[0] === "apply") {
      writeFileSync(path.join(turnDir, "output/result.json"), JSON.stringify(result));
      writeFileSync(path.join(turnDir, "output/receipt.json"), JSON.stringify({ usage }));
    }
    if (args[0] === "get") return JSON.stringify({ status: { phase: "Succeeded" } });
    if (args[0] === "delete") {
      assert.deepEqual(args, ["delete", "agentrun", "tf4-test-run-001", "-n", "tf4", "--ignore-not-found", "--wait=false"]);
      assert.match(readFileSync(path.join(turnDir, "agentrun.json"), "utf8"), /Succeeded/);
    }
    return "";
  });
  const outcome = await runner.execute({ label: "test", runtime: "fake", task: {}, prompt: "", budget: 20 });
  assert.deepEqual(lifecycle, ["apply", "get", "delete"]);
  assert.deepEqual(outcome.usage, usage);
  assert.deepEqual(outcome.result, result);
  assert.match(readFileSync(path.join(outcome.outputDir, "receipt.json"), "utf8"), /"input":10/);
});

test("browser workflow fills credentials only on the bound origin", async () => {
  const origin = "http://127.0.0.1:4401";
  const other = "http://127.0.0.1:4402";
  const secret = "FAKE-KEY-FOR-TESTING";
  const filled: string[] = [];
  let url = "";
  const page = {
    url: async () => url,
    goto: async (to: string) => { url = to; },
    locator: () => ({ fill: async (value: string) => { filled.push(value); },
      selectOption: async () => [], click: async () => undefined, isVisible: async () => true }),
    getByText: () => { throw new Error("Unexpected text lookup"); },
    keyPress: async () => undefined,
    screenshot: async () => undefined,
  };
  const context = { pages: async () => [page], newPage: async () => page };
  const login = { selector: "#password", fromSecret: "TF4_WORKFLOW_PASSWORD", credentialOrigin: origin };
  const checks = await runBrowserWorkflow(context, { origins: [origin, other], phases: [
    { id: "login", steps: [{ open: origin }, login] },
    { id: "wrong-origin", steps: [{ open: other }, { ...login, credentialOrigin: "http://127.0.0.1:4403" }] },
  ] }, "", { TF4_WORKFLOW_PASSWORD: secret });
  assert.deepEqual(filled, [secret]);
  assert.deepEqual(checks, [{ id: "login", passed: true }, { id: "wrong-origin", passed: false, step: 2 }]);
  await assert.rejects(runBrowserWorkflow(context, { origins: ["https://example.invalid"], phases: [] }, "", {}),
    /loopback relays/);
});

test("model slots select only the configured deployment names, with primary as fallback", () => {
  const env = { CODEX_MODEL: "main", CODEX_SECONDARY_MODEL: "light" };
  assert.equal(selectModel(undefined, env), "main");
  assert.equal(selectModel("primary", env), "main");
  assert.equal(selectModel("secondary", env), "light");
  assert.equal(selectModel("secondary", { ...env, CODEX_SECONDARY_MODEL: "" }), "main");
});

test("the AgentRun manifest carries only the claim fields; Crossplane renders the Job", () => {
  const manifest = agentRunManifest({ name: "tf4-r-001", namespace: "tf4", runtime: "codex", image: "tf4/agent-codex:0.1.0", runDir: "r/agent/001-x", timeoutSeconds: 600, rawTokenBudget: 300000, secretName: "tf4-llm", env: {} });
  assert.equal(manifest.apiVersion, "tf4.transforge.io/v1alpha1");
  assert.equal(manifest.kind, "AgentRun");
  assert.deepEqual(Object.keys(manifest.spec).sort(), ["env", "image", "rawTokenBudget", "runDir", "runtime", "secretName", "timeoutSeconds"]);
});

test("only model AgentRuns reference runtime-specific LLM Secrets", () => {
  const base = { name: "tf4-r-001", namespace: "tf4", image: "tf4/controller:0.1.0", runDir: "r/agent/001-x", timeoutSeconds: 600, rawTokenBudget: 300000, env: {} };
  for (const [runtime, controllerMode] of [["fake", undefined], ["validator-browser", undefined], ["controller-browser", "scripted"]] as const) {
    const { spec } = agentRunManifest({ ...base, runtime, controllerMode, secretName: "tf4-llm" });
    assert.ok(!("secretName" in spec) && !("stagehandTargetImage" in spec));
  }
  assert.equal(agentRunManifest({ ...base, runtime: "codex" }).spec.secretName, "tf4-llm");
  assert.equal(agentRunManifest({ ...base, runtime: "claude-code", image: "tf4/agent-claude:0.1.0", secretName: "tf4-llm" }).spec.secretName, "tf4-claude");
  const { spec } = agentRunManifest({ ...base, runtime: "controller-browser", controllerMode: "stagehand" });
  assert.equal(spec.secretName, "tf4-llm");
  assert.equal(spec.stagehandTargetImage, base.image);
});

test("no engine source creates Jobs or runs a local agent process", () => {
  for (const file of ["src/agents/crossplane.ts", "src/cli.ts", "src/engine/run.ts"]) {
    const source = readFileSync(file, "utf8");
    assert.ok(!/batch\/v1|kind: "Job"|codex exec/.test(source), file);
  }
});

test("the XRD is a namespaced AgentRun and the composition renders a locked-down Job through patch-and-transform", () => {
  const xrd = doc("infra/crossplane/xrd.yaml");
  assert.deepEqual([xrd.spec.scope, xrd.spec.group, xrd.spec.names.kind], ["Namespaced", "tf4.transforge.io", "AgentRun"]);
  const spec = xrd.spec.versions[0].schema.openAPIV3Schema.properties.spec;
  assert.deepEqual([...spec.required].sort(), ["image", "rawTokenBudget", "runDir", "runtime", "timeoutSeconds"]);
  assert.deepEqual(Object.keys(xrd.spec.versions[0].schema.openAPIV3Schema.properties.status.properties).sort(), ["exitCode", "failed", "finishedAt", "phase", "startedAt", "succeeded"]);
  const composition = doc("infra/crossplane/composition.yaml");
  assert.equal(composition.spec.mode, "Pipeline");
  assert.equal(composition.spec.pipeline[0].functionRef.name, "function-patch-and-transform");
  const resource = composition.spec.pipeline[0].input.resources[0];
  const job = resource.base.spec.forProvider.manifest;
  assert.equal(resource.base.kind, "Object");
  assert.equal(job.kind, "Job");
  assert.equal(job.spec.backoffLimit, 0);
  assert.ok(job.spec.ttlSecondsAfterFinished > 0);
  const pod = job.spec.template.spec;
  assert.equal(pod.shareProcessNamespace, false);
  assert.equal(pod.automountServiceAccountToken, false);
  assert.ok(!pod.containers[0].envFrom);
  assert.deepEqual([pod.securityContext.runAsNonRoot, pod.containers[0].securityContext.allowPrivilegeEscalation, pod.containers[0].securityContext.capabilities.drop], [true, false, ["ALL"]]);
  assert.ok(pod.containers[0].resources.limits.memory && pod.containers[0].resources.limits.cpu);
  assert.equal(pod.containers[0].securityContext.readOnlyRootFilesystem, true);
  assert.deepEqual(pod.containers[0].volumeMounts.map((mount: { name: string; mountPath: string; readOnly?: boolean }) => [mount.mountPath, Boolean(mount.readOnly)]),
    [["/work/input", true], ["/work/workspace", false], ["/work/output", false], ["/tf4", true], ["/tmp", false]]);
  const targets = resource.patches.map((patch: { toFieldPath: string }) => patch.toFieldPath);
  for (const field of ["activeDeadlineSeconds", "containers[0].image", "envFrom[0].secretRef.name", "volumes[0].hostPath.path", "volumes[2].hostPath.path", "status.phase", "status.startedAt"])
    assert.ok(targets.some((target: string) => target.includes(field)), field);
  const sidecar = resource.patches.find((patch: { fromFieldPath: string }) => patch.fromFieldPath === "spec.stagehandTargetImage");
  const target = JSON.parse(sidecar.transforms[0].string.fmt);
  assert.equal(target.restartPolicy, "Always");
  assert.equal(target.securityContext.readOnlyRootFilesystem, true);
  assert.deepEqual(target.volumeMounts, [{ name: "input", mountPath: "/work/input", readOnly: true },
    { name: "target-scratch", mountPath: "/tmp" }]);
  assert.ok(!target.envFrom);
});

test("VNC liveness checks the RFB greeting and restarts only the x11vnc sidecar", () => {
  const resource = doc("infra/crossplane/composition.yaml").spec.pipeline[0].input.resources[0];
  const sidecars = resource.patches
    .filter((patch: { fromFieldPath: string; toFieldPath: string }) =>
      patch.fromFieldPath === "spec.vncImage" && patch.toFieldPath.includes("initContainers["))
    .map((patch: { transforms: { string: { fmt: string } }[] }) => JSON.parse(patch.transforms[0]!.string.fmt));
  const vnc = sidecars.find((container: { name: string }) => container.name === "x11vnc");
  assert.equal(vnc.restartPolicy, "Always");
  assert.ok(vnc.livenessProbe.failureThreshold > 1);
  assert.deepEqual(vnc.livenessProbe.exec, vnc.readinessProbe.exec);
  assert.deepEqual(vnc.livenessProbe.exec.command.slice(0, 2), ["python3", "-c"]);
  assert.match(vnc.livenessProbe.exec.command[2], /127\.0\.0\.1.*5900.*RFB .*read\(12\)/);
  assert.ok(sidecars.filter((container: { livenessProbe?: object }) => container.livenessProbe).length === 1);
  assert.equal(resource.base.spec.forProvider.manifest.spec.template.spec.containers[0].livenessProbe, undefined);
});

test("target build and serve receive only the allowlisted environment", async () => {
  assert.deepEqual(targetEnv({ PATH: "/bin", HOME: "/tmp", NODE_EXTRA_CA_CERTS: "/ca.pem", FAKE_PRIVATE_VALUE: "fixture" }), { PATH: "/bin", HOME: "/tmp", NODE_EXTRA_CA_CERTS: "/ca.pem" });
  const old = process.env.TF4_TEST_PRIVATE_ENV;
  process.env.TF4_TEST_PRIVATE_ENV = "fixture";
  try {
    const check = 'if (!process.env.PATH || process.env.TF4_TEST_PRIVATE_ENV || process.env.CODEX_API_KEY) process.exit(2);';
    const salvaged = tempDir("env-salvaged");
    writeFileSync(path.join(salvaged, "fixture.json"), "{}");
    const requireSalvage = 'if (require("node:fs").readFileSync("salvaged/fixture.json", "utf8") !== "{}") process.exit(5);';
    const server = startTarget({
      build: { cmd: process.execPath, args: ["-e", check + requireSalvage + 'if (process.env.PORT) process.exit(3);'] },
      serve: { cmd: process.execPath, args: ["-e", check + 'if (process.env.PORT !== "4321") process.exit(4);'], port: 4321 },
    }, { cwd: path.join(tempDir("env-work"), "build"), input: tempDir("env-input"), salvaged });
    assert.deepEqual(await once(server, "exit"), [0, null]);
  } finally {
    if (old === undefined) delete process.env.TF4_TEST_PRIVATE_ENV; else process.env.TF4_TEST_PRIVATE_ENV = old;
  }
});

test("usage is read from the maximum cumulative counters in the JSON events", () => {
  const usage = usageFromEvents(['{"type":"x"}', '{"usage":{"input_tokens":10,"output_tokens":2,"cached_input_tokens":4}}', "not json", '{"usage":{"input_tokens":30,"output_tokens":5}}']);
  assert.deepEqual(usage, { input: 30, cached: 4, output: 5 });
});

test("Codex request telemetry reads observed response usage and retains only tool classifications", () => {
  const request = (id: string, input: number) => ({ type: "token_usage_record", payload: {
    response_id: id, usage: { input_tokens: input, cached_input_tokens: 30, output_tokens: 12, reasoning_output_tokens: 7 },
  } });
  const call = { type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "a",
    arguments: "not part of the receipt" } };
  const records = [request("first", 40), call, call, request("second", 60), request("second", 60), request("invalid", 20),
    { type: "response_item", payload: { type: "custom_tool_call", name: "private-tool", input: "not part of the receipt" } },
    { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 40 } } } }];
  assert.deepEqual(codexTelemetry([...records.map(value => JSON.stringify(value)), "{"]), [
    { kind: "request", input: 40, cached: 30, output: 12, reasoning: 7 },
    { kind: "tool", tool: "exec_command" },
    { kind: "request", input: 60, cached: 30, output: 12, reasoning: 7 },
    { kind: "tool", tool: "custom_tool_call" },
  ]);
});
