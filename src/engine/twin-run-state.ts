// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import type { Esb } from "../esb/index.ts";

export const twinStateEvent = "tf4.twin-state.v1";
export const twinStages = ["analyse", "salvage", "analyse-domains", "architecture", "generated-tasks", "implement", "parity"] as const;
const candidateArchitecture = ["architecture-model.json", "architecture-candidate.svg", "architecture-candidate.drawio",
  "architecture-candidate.html", "architecture-candidate.json"] as const;
const presentation = "architecture-candidate-presentation.svg";
const transition = z.strictObject({
  stage: z.enum(twinStages), iteration: z.number().int().min(1).max(5),
  sequence: z.number().int().positive(),
  retrying: z.literal(true).optional(),
  gate: z.enum(["compile", "contract", "fixtures", "smoke", "parity", "promotion"]).optional(),
  status: z.enum(["running", "passed", "failed", "skipped", "blocked", "waiting_approval"]),
  outcome: z.enum(["promoted", "failed", "blocked", "candidate-only", "interrupted"]).optional(),
  commit: z.string().regex(/^[a-f0-9]{40}$/).optional(),
  artifacts: z.array(z.enum([...candidateArchitecture, presentation])).max(candidateArchitecture.length + 1).optional(),
});
export const twinStateSchema = z.strictObject({
  runId: z.string(),
  transitions: z.array(transition).min(1).max(256),
});
export type TwinState = z.infer<typeof twinStateSchema>;
type Transition = z.infer<typeof transition>;

export function trackTwinState(esb: Esb, runId: string, enabled = false) {
  const transitions: Transition[] = [];
  const last = () => transitions.at(-1);
  async function record(next: Omit<Transition, "sequence">) {
    if (!enabled || !esb.setEvent) return;
    transitions.push({ ...next, sequence: transitions.length + 1 });
    // One DBOS transaction checkpoints the event and its workflow operation.
    await esb.setEvent(twinStateEvent, { runId, transitions: [...transitions] });
  }
  const stage = (stage: Transition["stage"], status: Transition["status"], iteration = 1) =>
    record({ stage, iteration, status });
  const gate = (gate: NonNullable<Transition["gate"]>, status: Transition["status"], iteration: number, commit: string) =>
    record({ stage: "parity", gate, iteration, status, commit });
  const architecture = (iteration: number, commit: string, presented: boolean) =>
    record({ stage: "parity", iteration, status: "running", commit,
      artifacts: presented ? [...candidateArchitecture, presentation] : [...candidateArchitecture] });
  const retry = (iteration: number, commit: string) =>
    record({ stage: "parity", iteration, status: "failed", commit, retrying: true });
  const finish = async (outcome: NonNullable<Transition["outcome"]>, commit?: string) => {
    const current = last();
    if (!current) return;
    const { stage, iteration, gate } = current;
    await record({ stage, iteration, gate, commit: commit ?? current.commit, outcome,
      status: outcome === "promoted" ? "passed" : outcome === "blocked" || outcome === "candidate-only" ? "blocked" : "failed" });
  };
  return { stage, gate, architecture, retry, finish };
}

export type TwinStateTracker = ReturnType<typeof trackTwinState>;
