// Implements agent.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { TerminatedPod } from "./takeover-pod.ts";

/** Describes agent Turn. */
export interface AgentTurn { prompt: string; cwd: string; label: string; role?: "summary"; modelSlot?: "primary" | "secondary"; inputs?: Record<string, string> }
/** Describes agent Usage. */
export interface AgentUsage { inputTokens: number; outputTokens: number; rawTokens: number; cachedInputTokens?: number }
/** Describes agent Result. */
export interface AgentResult { lastMessage: string; usage: AgentUsage; stoppedForBudget?: boolean; stoppedForStepLimit?: boolean }
/** Describes turn Limits. */
export type TurnLimits = { perTurnRawTokens: number; perTurnUncachedTokens?: number };
/** Describes agent Budget. */
export type AgentBudget = TurnLimits & { perRunRawTokens: number };
/** Describes agent. */
export interface Agent { run(turn: AgentTurn, limits: TurnLimits): Promise<AgentResult> }

/** Implements the budget Exceeded. */
export class BudgetExceeded extends Error {}
/** Implements the agent Step Limit Exceeded. */
export class AgentStepLimitExceeded extends Error {}
export const takeoverBudgetEstimate = z.strictObject({
  kind: z.literal("reserved-allowance"), rawTokens: z.number().int().nonnegative(),
  requestId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/), podUid: z.uuid(),
});
export type TakeoverBudgetEstimate = z.infer<typeof takeoverBudgetEstimate>;
export class InterruptedAgentTurn extends Error {
  budgetEstimate?: TakeoverBudgetEstimate;
  constructor(readonly requestId: string, readonly turnDir: string, readonly termination: TerminatedPod, readonly workspace?: string) {
    super("Agent turn interrupted for workspace takeover.");
  }
}

export class AgentRunQuiescenceUnverified extends Error {
  constructor(cause: unknown) {
    super("Takeover could not verify AgentRun termination.", { cause });
  }
}
const recordedUsage = z.object({ runTotalRawTokens: z.number().int().nonnegative(), takeoverEstimate: takeoverBudgetEstimate.optional() });

/** Enforces per-run raw token budgets and records one receipt per turn. */
export class BudgetedAgent implements Agent {
  used = 0;
  private turn = 0;
  private restored = false;
  private estimates = new Map<string, TakeoverBudgetEstimate>();
  constructor(private readonly inner: Agent, private readonly receiptsDir: string,
    private readonly budgets: AgentBudget) {}
  async run(turn: AgentTurn, limits?: { perTurnRawTokens: number }) {
    if (!this.restored) {
      await mkdir(this.receiptsDir, { recursive: true });
      for (const file of await readdir(this.receiptsDir)) {
        const index = /^(\d{3,})-[a-zA-Z0-9_-]+\.json$/.exec(file)?.[1];
        if (!index) continue;
        const previous = recordedUsage.parse(JSON.parse(await readFile(path.join(this.receiptsDir, file), "utf8")));
        this.turn = Math.max(this.turn, Number(index));
        this.used = Math.max(this.used, previous.runTotalRawTokens);
        if (previous.takeoverEstimate) this.estimates.set(this.estimateKey(previous.takeoverEstimate), previous.takeoverEstimate);
      }
      this.restored = true;
    }
    if (this.used >= this.budgets.perRunRawTokens) throw new BudgetExceeded(`Run token budget ${this.budgets.perRunRawTokens} is exhausted before ${turn.label}.`);
    const remaining = this.budgets.perRunRawTokens - this.used;
    const perTurnUncachedTokens = this.budgets.perTurnUncachedTokens === undefined ? undefined :
      Math.min(this.budgets.perTurnUncachedTokens, limits?.perTurnRawTokens || Infinity, remaining);
    const perTurnRawTokens = Math.min(this.budgets.perTurnRawTokens, remaining,
      perTurnUncachedTokens === undefined ? limits?.perTurnRawTokens || Infinity : Infinity);
    const receipt = path.join(this.receiptsDir, `${String(++this.turn).padStart(3, "0")}-${turn.label.replace(/[^a-z0-9-]/gi, "_")}.json`);
    const caps = { perTurnRawTokens, perTurnUncachedTokens, perRunRawTokens: this.budgets.perRunRawTokens };
    const result = await this.inner.run(turn, { perTurnRawTokens, ...(perTurnUncachedTokens !== undefined && { perTurnUncachedTokens }) })
      .catch(async error => {
        if (error instanceof InterruptedAgentTurn) {
          const estimate: TakeoverBudgetEstimate = { kind: "reserved-allowance", rawTokens: perTurnRawTokens,
            requestId: error.requestId, podUid: error.termination.podUid };
          const key = this.estimateKey(estimate);
          const existing = this.estimates.get(key);
          if (!existing) {
            const charged = this.used + estimate.rawTokens;
            await writeFile(`${receipt}.tmp`, JSON.stringify({ label: turn.label, ...caps, interrupted: true,
              takeoverEstimate: estimate, stoppedForBudget: false, runTotalRawTokens: charged, at: new Date().toISOString() }, null, 2));
            await rename(`${receipt}.tmp`, receipt);
            this.used = charged;
            this.estimates.set(key, estimate);
          }
          error.budgetEstimate = existing ?? estimate;
          throw error;
        }
        if (error instanceof AgentRunQuiescenceUnverified) throw error;
        await writeFile(`${receipt}.tmp`, JSON.stringify({ label: turn.label, ...caps, failed: true, stoppedForBudget: false,
          runTotalRawTokens: this.used, at: new Date().toISOString() }, null, 2));
        await rename(`${receipt}.tmp`, receipt);
        throw error;
      });
    this.used += result.usage.rawTokens;
    const uncachedTokens = result.usage.rawTokens - (result.usage.cachedInputTokens ?? 0);
    const stoppedForBudget = Boolean(result.stoppedForBudget) || result.usage.rawTokens > perTurnRawTokens ||
      (perTurnUncachedTokens !== undefined && uncachedTokens > perTurnUncachedTokens);
    await writeFile(`${receipt}.tmp`, JSON.stringify({ label: turn.label, usage: result.usage, stoppedForBudget,
      stoppedForStepLimit: result.stoppedForStepLimit, ...caps, uncachedTokens,
      runTotalRawTokens: this.used, at: new Date().toISOString() }, null, 2));
    await rename(`${receipt}.tmp`, receipt);
    if (stoppedForBudget) throw new BudgetExceeded(`Turn ${turn.label} stopped: raw token budget exceeded (${result.usage.rawTokens}).`);
    if (result.stoppedForStepLimit) throw new AgentStepLimitExceeded(`Turn ${turn.label} stopped: ${result.lastMessage}.`);
    return result;
  }

  private estimateKey(estimate: TakeoverBudgetEstimate) { return `${estimate.requestId}:${estimate.podUid}`; }
}

/** Deterministic agent for tests: the handler writes files in cwd and returns its final message. */
export class FakeAgent implements Agent {
  turns: AgentTurn[] = [];
  constructor(private readonly handler: (turn: AgentTurn, index: number) => Promise<string>, private readonly tokens = 100) {}
  async run(turn: AgentTurn) {
    this.turns.push(turn);
    const lastMessage = await this.handler(turn, this.turns.length - 1);
    return { lastMessage, usage: { inputTokens: this.tokens, outputTokens: 0, rawTokens: this.tokens } };
  }
}
