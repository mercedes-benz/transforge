// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Describes row. */
export type Row = Record<string, string | number | boolean | null>;
/** Describes changes. */
export interface Changes { added: Row[]; removed: Row[]; changed: { before: Row; after: Row }[] }

const canonical = (row: Row) => JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)));

/** Returns diff Rows. */
export function diffRows(before: Row[], after: Row[], keyFields: string[]): Changes {
  if (!keyFields.length) throw new Error("A nonempty row key is required.");
  const index = (rows: Row[]) => {
    const result = new Map<string, Row>();
    for (const row of rows) {
      if (keyFields.some(field => !Object.hasOwn(row, field) || row[field] === null)) throw new Error("Snapshot row has no complete key.");
      const key = JSON.stringify(keyFields.map(field => row[field]));
      if (result.has(key)) throw new Error("Snapshot contains duplicate keys.");
      result.set(key, row);
    }
    return result;
  };
  const prior = index(before), current = index(after);
  const result: Changes = { added: [], removed: [], changed: [] };
  for (const key of [...new Set([...prior.keys(), ...current.keys()])].sort()) {
    const old = prior.get(key), next = current.get(key);
    if (!old && next) result.added.push(next);
    else if (!next && old) result.removed.push(old);
    else if (old && next && canonical(old) !== canonical(next)) result.changed.push({ before: old, after: next });
  }
  return result;
}

/** Compare Changes. */
export function compareChanges(legacy: Changes, target: Changes) {
  const signature = (value: Changes) => JSON.stringify({
    added: value.added.map(canonical).sort(), removed: value.removed.map(canonical).sort(),
    changed: value.changed.map(change => JSON.stringify([canonical(change.before), canonical(change.after)])).sort(),
  });
  return { passed: signature(legacy) === signature(target), legacy: counts(legacy), target: counts(target) };
}

const counts = (changes: Changes) => ({ added: changes.added.length, removed: changes.removed.length, changed: changes.changed.length });

/** Compare Mutation. */
export async function compareMutation(input: { id: string; keys: string[]; snapshot(side: "legacy" | "target"): Promise<Row[]>; mutate(): Promise<void> }) {
  const [legacyBefore, targetBefore] = await Promise.all([input.snapshot("legacy"), input.snapshot("target")]);
  await input.mutate();
  const [legacyAfter, targetAfter] = await Promise.all([input.snapshot("legacy"), input.snapshot("target")]);
  return { id: input.id, ...compareChanges(diffRows(legacyBefore, legacyAfter, input.keys), diffRows(targetBefore, targetAfter, input.keys)) };
}
