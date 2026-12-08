// Declares types for OpenMRS browser workflows.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
/** Returns clinician Workflow. */
export function clinicianWorkflow(side: "legacy" | "target", family: string, identifier: string,
  testIds?: Record<string, string>): { phases: { steps: { capture?: string }[] }[] };
