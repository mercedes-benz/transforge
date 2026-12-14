// Defines the shared state that the legacy draft stages exchange.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { z } from "zod";
import type { Agent, AgentBudget } from "../agents/agent.ts";
import type { BuildDiagnostic } from "../checks/build-diagnostics.ts";
import type { ArchitectureContract } from "../project/architecture.ts";
import type { Playbook } from "../playbook/schema.ts";
import type { generationBudgetSettings } from "./generation-budget.ts";
import type { createTurns } from "./legacy-draft-turns.ts";
import type { readPlanV2 } from "./legacy-plan-v2.ts";
import type { reviseLegacySlices } from "./legacy-slice-revision.ts";
import type { legacySlices, SlicePlan } from "./legacy-slices.ts";
import type { WaveProofRepair } from "./legacy-wave-repair.ts";
import type { LiveCursor } from "./live-recovery.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import type { readNfrRevision, resolveNfrRevision } from "./nfr-contract-revision.ts";
import type { retainCandidate } from "./publish-target.ts";
import type { DraftReplay } from "./takeover-replay.ts";
import type { Stage } from "./types.ts";

export const waveSize = 8;
export type RepairMode = boolean | "compile-only" | "diagnostics-only";
export type Wave = { throughSlice: number; round: number; candidateSha: string; completedUnits: ReadonlySet<string> };
export type DraftStage = Pick<Stage, "run" | "assets"> & Partial<Pick<Stage, "esb" | "scaling">> &
  { targetStack?: Playbook["targetStack"]; verifyContract?: () => Promise<void>; slicePlanningTokens?: number; trackBudgets?: Readonly<Record<string, number>>;
    liveRecovery?: LiveCursor; retainCandidate?: (step: string, sha: string) => ReturnType<typeof retainCandidate> };
export type DraftGate = (round: number, buildDir: string, canMutate: (action: string) => boolean) =>
  Promise<{ failures: string[]; patchable: boolean; compilation?: BuildDiagnostic[]; allowPublication?: boolean;
    allowParityPending?: boolean; candidateSha?: string; verificationBlocked?: string; diagnostics?: BuildDiagnostic[] }>;
export type DraftRevision = ReturnType<typeof resolveNfrRevision> & { provision: () => Promise<void>;
  recorded?: NonNullable<Awaited<ReturnType<typeof readNfrRevision>>> };
export type DraftCheckpoint = (wave: Wave) => Promise<{ failures: string[]; implicated?: string[]; compilation?: BuildDiagnostic[]; proofRepairs?: WaveProofRepair[] }>;
export type DraftAdaptiveBudget = { settings: z.infer<typeof generationBudgetSettings>; agentFor: (budget: AgentBudget) => Agent };

export interface DraftContext extends ReturnType<typeof createTurns> {
  stage: DraftStage; agent: Agent; replay: DraftReplay | undefined; runDir: string; target: string; ledger: string; budget: number;
  loop: { maxConvertIterations: number; stagnationWindow?: number }; plan: SlicePlan; rules: LockedNfrRules; architecture?: ArchitectureContract;
  review?: (round: number) => Promise<(action: string) => boolean>; checkpoint?: DraftCheckpoint; revision?: DraftRevision; gate: DraftGate;
  retain: (step: string, sha: string) => ReturnType<typeof retainCandidate> | undefined; announceGate: (candidateSha: string, round: number) => void;
  mountRevision: (input: string) => Promise<void>; revisionInstructions: string; npmInstructions: string; cachedDependencies: string;
  mount: (input: string, maven?: boolean) => Promise<void>; repairInstructions: () => Promise<string>;
  dispatchPrompt: (name: string, data?: object) => Promise<string>;
  slices: Awaited<ReturnType<typeof legacySlices>>; manifest: Record<string, unknown>[]; prior: Awaited<ReturnType<typeof reviseLegacySlices>>;
  firstUnstarted: number; coveredUnits: Iterable<string>; prompt: string; revisedPrompt: string; increasedAllowance?: AgentBudget;
  recordedPlan?: Awaited<ReturnType<typeof readPlanV2>>; throughCheckpoint: number; completedUnits: Set<string>;
  filesByUnit: Map<string, Set<string>>; unitDeps: ReadonlyMap<string, readonly string[]>; dag: boolean; batchLimit: number; turnLimits: { perTurnRawTokens: number };
}
