// Implements progress.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const crawlSchema = z.object({ discovered: count, visited: count, frontier: count, blockedMutations: count, at: z.iso.datetime() });
const planSchema = z.object({ slices: count, waves: count.optional() });
const slicePlanSchema = z.object({ slices: z.array(z.unknown()) });
const names = (dir: string) => readdir(dir).catch(() => []);
/** Read Run Progress. */
export async function readRunProgress(root: string, containedFile: (root: string, relative: string) => Promise<string | undefined>) {
  async function evidence<T>(relative: string, schema: z.ZodType<T>) {
    const file = await containedFile(root, relative);
    if (!file) return;
    try {
      const result = schema.safeParse(JSON.parse(await readFile(file, "utf8")));
      if (result.success) return { data: result.data, at: (await stat(file)).mtime.toISOString() };
    } catch { /* evidence may be in the process of being written */ }
  }
  const turn = (await names(path.join(root, "agent"))).filter(name => /^\d+-legacy-session$/.test(name))
    .sort((a, b) => parseInt(b) - parseInt(a))[0];
  const ledger = "inventory/generation-slices";
  const [crawl, plan, slicePlan, slices, waves] = await Promise.all([
    turn ? evidence(`agent/${turn}/output/crawl-progress.json`, crawlSchema) : undefined,
    evidence(`${ledger}/progress-plan.json`, planSchema),
    evidence(`${ledger}/plan.json`, slicePlanSchema),
    names(path.join(root, ledger)),
    names(path.join(root, ledger, "waves")),
  ]);
  const recordedSlices = await Promise.all(slices.filter(name => /^[1-9]\d*\.json$/.test(name)).map(name =>
    evidence(`${ledger}/${name}`, z.object({ status: z.literal("generated") }))));
  const recordedWaves = await Promise.all(waves.filter(name => /^[1-9]\d*-\d+\.json$/.test(name)).map(name =>
    evidence(`${ledger}/waves/${name}`, z.object({ throughSlice: count, failures: z.array(z.unknown()) }))));
  const generated = recordedSlices.filter(Boolean).length;
  const verified = new Set(recordedWaves.flatMap(row => row?.data.failures.length === 0 ? [row.data.throughSlice] : [])).size;
  const slicesTotal = plan?.data.slices ?? slicePlan?.data.slices.length;
  const at = [plan?.at, slicePlan?.at, ...recordedSlices.map(row => row?.at), ...recordedWaves.map(row => row?.at)].filter(Boolean).sort().at(-1);
  return { crawl: crawl?.data,
    generation: at ? { slices: generated, waves: verified, slicesTotal, wavesTotal: plan?.data.waves, at } : undefined };
}
