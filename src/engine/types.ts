// Implements types.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Agent, AgentBudget } from "../agents/agent.ts";
import type { ReceiptAsset } from "../agents/assets.ts";
import type { BrowserBlocks } from "../blocks/browser.ts";
import type { DeployVerifier } from "../checks/legacy-deployment.ts";
import type { CandidateBinding } from "../checks/legacy-evidence.ts";
import type { LiveVerifierKeys, SignedRuntimeEvidence } from "../checks/signed-runtime-evidence.ts";
import type { TraceabilityVerifier } from "../checks/legacy-traceability-gate.ts";
import type { buildVerifierImage } from "../checks/verify-image-builder.ts";
import type { RuntimeReplayVerifier } from "../checks/verify-runtime-replay.ts";
import type { EffectiveScaling } from "./scaling.ts";
import type { Esb } from "../esb/index.ts";
import type { Playbook } from "../playbook/schema.ts";
import type { BackendTarget } from "../playbook/target-stack.ts";
import type { NewRunOptions } from "./run-options.ts";
import type { LiveRecovery } from "./live-recovery.ts";

/** Describes run Args. */
export interface RunArgs { runId: string; projectFile: string; playbookFile: string; agentId?: string; options?: NewRunOptions; only?: string[]; runBudget?: number; referencesDir?: string;
  workerPreflight?: boolean; clusterAdmitted?: boolean; contractReview?: boolean; liveRecovery?: LiveRecovery;
  /** Reuse verified salvage workspaces from this earlier run (re-checked here) for every category not listed in `redo`. */
  reuse?: string; redo?: string[] }
/** Describes run Deps. */
export interface RunDeps {
  runsDir: string;
  preflight?(): Promise<void>;
  seedDirectory?: string;
  repo?: string;
  agentFor(runId: string, runDir: string, budgets: AgentBudget, agent: Playbook["agent"],
    assets?: ReceiptAsset[], modelOverrides?: Pick<NewRunOptions, "primary" | "secondary">): Agent;
  blocksFor(runId: string, runDir: string, agent: Playbook["agent"], assets?: ReceiptAsset[]): BrowserBlocks;
  verifyTraceability?: TraceabilityVerifier;
  buildCandidateImage?: (input: { runId: string; candidateSha: string; runTests?: boolean; backend?: BackendTarget; buildCache?: { project: string } }) => ReturnType<typeof buildVerifierImage>;
  verifyRuntimeParity?: (candidate: CandidateBinding, canMutate: (action: string) => boolean) => Promise<SignedRuntimeEvidence[]>;
  liveVerifierKeys?: LiveVerifierKeys;
  verifyRuntimeReplay?: RuntimeReplayVerifier;
  verifyDeployment?: DeployVerifier;
  /** Test hook: called when a step body actually executes (not when its result is replayed). */
  onStep?(name: string): void;
}
/** Describes stage. */
export interface Stage { esb: Esb; deps: RunDeps; assets?: ReceiptAsset[]; options?: NewRunOptions; scaling?: EffectiveScaling; run<T>(name: string, fn: () => Promise<T>): Promise<T> }
/** Describes salvage Summary. */
export interface SalvageSummary { counts: Record<string, Record<string, number>>; hashes: Record<string, string>; mediaHashes: string[]; summaries: Record<string, string>; failures: Record<string, string> }
