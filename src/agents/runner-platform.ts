// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { CrossplaneAgent, preflightCrossplane, type CrossplaneOptions } from "./crossplane.ts";
import { CrossplaneBlocks, type BrowserBlocks } from "../blocks/browser.ts";
import type { Agent } from "./agent.ts";

interface RunnerPlatform {
  preflight(): Promise<void>;
  agent(options: CrossplaneOptions): Agent;
  browser(options: CrossplaneOptions): BrowserBlocks;
}

export const runnerPlatform: RunnerPlatform = {
  preflight: preflightCrossplane,
  agent: options => new CrossplaneAgent(options),
  browser: options => new CrossplaneBlocks(options),
};
