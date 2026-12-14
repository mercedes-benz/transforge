// Implements legacy wave repair.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";

/** Describes wave Proof Repair. */
export type WaveProofRepair = { family: string; failures: string[]; implicated: string[]; pinned?: string[]; targeted?: boolean };

const endpoint = /^Unwired Java endpoint: ([\w.$]+#[\w$]+\/\d+)\./;
const endpoints = (repair: WaveProofRepair) => [...new Set(repair.failures.flatMap(message => {
  const key = endpoint.exec(message)?.[1];
  return key ? [key] : [];
}))].sort();

/** Returns file Scoped Repair. */
export async function fileScopedRepair(waves: string, throughSlice: number, round: number, repair: WaveProofRepair) {
  if (!repair.pinned?.length) return;
  if (repair.targeted) return repair.pinned;
  if (round < 2) return;
  const keys = endpoints(repair);
  if (!keys.length) return;
  const matched = JSON.stringify(keys);
  let observed = 0, laterFailed = true;
  for (let previous = round - 1; previous >= 0; previous--) {
    const row = await readFile(path.join(waves, `${throughSlice}-${previous}.json`), "utf8").then(JSON.parse, error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!row?.build?.passed || row.compilation?.length) return;
    const failed = (row.proofRepairs as WaveProofRepair[] | undefined)?.find(item => item.family === repair.family);
    if (failed) {
      if (JSON.stringify(endpoints(failed)) !== matched) return;
      if (laterFailed && ++observed === 2) return repair.pinned;
      laterFailed = true;
    } else {
      if (!keys.every(key => (row.wiring?.java ?? row.wiring?.csharp)?.unwiredReasons?.[key] === "route")) return;
      laterFailed = false;
    }
  }
}
