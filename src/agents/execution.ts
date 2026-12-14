// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { CrossplaneOptions, TurnOutcome, TurnSpec } from "./crossplane.ts";

export interface AgentExecution {
  readonly options: CrossplaneOptions;
  supports(runtime: string): boolean;
  execute(spec: TurnSpec): Promise<TurnOutcome>;
}

export function executeTurn(runner: AgentExecution, spec: TurnSpec) {
  if (!runner.supports(spec.runtime)) throw new Error(`No image is configured for agent runtime ${spec.runtime}.`);
  return runner.execute(spec);
}
