// Tests workflow visual.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { compareWorkflowEvidence } from "../images/shared/look-and-feel.mjs";
import { loadTwinPlaybook } from "../modules/twin-browser-api/playbook.ts";
import { clinicianWorkflow } from "../projects/openmrs-browser-workflows.mjs";
import { tempDir } from "./helpers.ts";

test("the twin visual gate requires matching screenshot and DOM evidence at every declared checkpoint", async () => {
  const { visualParity: policy } = await loadTwinPlaybook("playbooks/openmrs-to-spring-boot-react.yaml");
  assert.ok(policy);
  const root = tempDir("workflow-visual");
  const directories = { legacy: path.join(root, "legacy"), target: path.join(root, "target") };
  const write = (side: keyof typeof directories, id: string, color = 255, tag = "BUTTON") => {
    const name = path.join(directories[side], `visual-${id}`);
    const image = new PNG({ width: 8, height: 8 });
    image.data.fill(color);
    writeFileSync(`${name}.png`, PNG.sync.write(image));
    writeFileSync(`${name}.json`, JSON.stringify([{ tag, parent: "BODY", rect: [0, 0, 8, 8], role: null, style: "block" }]));
  };
  for (const side of ["legacy", "target"] as const) {
    mkdirSync(directories[side]);
    const phases: { steps: { capture?: string }[] }[] = clinicianWorkflow(side, "fixture", "fixture", undefined).phases;
    assert.deepEqual(phases.flatMap(phase => phase.steps.flatMap(step => step.capture ?? [])), policy.checkpoints);
    for (const id of policy.checkpoints) if (side !== "target" || id !== "vitals") write(side, id);
  }
  assert.equal(compareWorkflowEvidence(directories, policy).passed, false);
  write("target", "vitals", 0);
  assert.equal(compareWorkflowEvidence(directories, policy).passed, false);
  write("target", "vitals", 255, "INPUT");
  assert.equal(compareWorkflowEvidence(directories, policy).passed, false);
  write("target", "vitals");
  assert.equal(compareWorkflowEvidence(directories, policy).passed, true);
});
