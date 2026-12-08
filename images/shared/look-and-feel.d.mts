// Declares types for visual checks.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Scores = { ssim: number; dom: number; cssLayout: number };
type Frame = { nodes: { tag: string; parent?: string; role: string | null; rect: [number, number, number, number]; style: string }[];
  image: { width: number; height: number; data: Uint8Array } };
/** Compare Look And Feel. */
export function compareLookAndFeel(baseline: Frame, candidate: Frame, minimum?: Scores): Scores & { passed: boolean };

/** Compare Workflow Evidence. */
export function compareWorkflowEvidence(directories: { legacy: string; target: string },
  policy: { checkpoints: string[]; minimum: Scores }): { passed: boolean };
