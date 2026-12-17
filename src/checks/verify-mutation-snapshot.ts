// Implements verify mutation snapshot.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { mutationDefinition, type MutationDefinition } from "../engine/legacy-mutation-definition.ts";
import { pinnedImage, snapshotMount, VerifyNamespace } from "./verify-kind.ts";

type Side = "legacy" | "target";
type Definition = MutationDefinition["snapshot"];
type ReadSnapshot = (side: Side, definition: Definition) => Promise<Record<string, string | null>[]>;
type PodExec = (args: string[], input: Buffer) => Promise<Buffer>;
/** Describes snapshot Adapter. */
export interface SnapshotAdapter {
  read(definition: Definition, side: Side, exec: PodExec): ReturnType<ReadSnapshot>;
}
const settings = z.strictObject({ image: pinnedImage, namespace: z.string(), endpoint: z.ipv4(),
  port: z.coerce.number().int().min(1).max(65535), deadlineSeconds: z.number().optional() });
const rows = z.array(z.record(z.string(), z.string().nullable())).max(1);
const corporatePsql = `
  PGHOST="$(cat '${snapshotMount}/host')"
  PGDATABASE="$(cat '${snapshotMount}/database')"
  PGUSER="$(cat '${snapshotMount}/username')"
  PGPASSWORD="$(cat '${snapshotMount}/password')"
  test -n "$PGHOST" && test -n "$PGDATABASE" && test -n "$PGUSER" && test -n "$PGPASSWORD"
  export PGHOST PGDATABASE PGUSER PGPASSWORD
  export PGSSLMODE=verify-full PGSSLROOTCERT='${snapshotMount}/ca.crt' PGCONNECT_TIMEOUT=5
  exec psql "$@"
`;

/** Defines postgres Snapshots. */
export const postgresSnapshots: SnapshotAdapter = {
  async read(input, side, exec) {
    const definition = mutationDefinition.shape.snapshot.parse(input);
    const scope = definition[side];
    const columns = [...definition.keys, ...definition.columns];
    const vars: string[] = ["-v", `schema=${scope.schema}`, "-v", `table=${scope.table}`];
    const select = columns.map((column, index) => {
      vars.push("-v", `col${index}=${column[side]}`, "-v", `out${index}=${column.target}`);
      return `:"col${index}"::text AS :"out${index}"`;
    });
    const where = definition.keys.map((key, index) => {
      vars.push("-v", `key${index}=${key.value}`);
      return `:"col${index}" = :'key${index}'`;
    });
    const sql = Buffer.from(`
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '2s';
SET LOCAL timezone = 'UTC';
SET LOCAL datestyle = 'ISO, YMD';
${side === "legacy" ? "SELECT NOT has_table_privilege(current_user, format('%I.%I', :'schema', :'table'), 'INSERT, UPDATE, DELETE, TRUNCATE');" : ""}
SELECT COALESCE(jsonb_agg(to_jsonb(snapshot)), '[]'::jsonb)
FROM (SELECT ${select.join(", ")} FROM :"schema".:"table" WHERE ${where.join(" AND ")} LIMIT 2) snapshot;
COMMIT;`);
    try {
      const output = await exec(["-X", "-qAt", "-v", "ON_ERROR_STOP=1", ...vars], sql);
      const lines = output.toString().trim().split("\n");
      if (side === "legacy" && lines.shift() !== "t") throw new Error("Legacy role has write access.");
      if (lines.length !== 1) throw new Error("Unexpected snapshot result.");
      return rows.parse(JSON.parse(lines[0]!));
    } catch {
      throw new Error("The verifier could not read exactly scoped mutation snapshot rows.");
    }
  },
};

/** With Corporate Snapshots. */
export async function withCorporateSnapshots<T>(
  config: z.input<typeof settings>, secret: string | undefined,
  fn: (read: (definition: Definition) => ReturnType<ReadSnapshot>) => Promise<T>,
  adapter: SnapshotAdapter = postgresSnapshots,
) {
  if (!secret) throw new Error("No operator-managed corporate snapshot Secret was configured.");
  const { image, namespace, endpoint, port, deadlineSeconds } = settings.parse(config);
  const cluster = new VerifyNamespace(undefined, namespace);
  const name = `snapshot-${randomBytes(8).toString("hex")}`;
  try {
    const pod = await cluster.snapshotJob(name, image, secret, endpoint, port, deadlineSeconds);
    return await fn(definition => adapter.read(definition, "legacy", (args, input) =>
      cluster.exec(pod, ["sh", "-ec", corporatePsql, "snapshot", ...args], input, 1_000_000)));
  } finally {
    await cluster.closeSnapshot(name);
  }
}

/** Returns candidate Snapshots. */
export function candidateSnapshots(cluster: VerifyNamespace, pod: string, adapter: SnapshotAdapter = postgresSnapshots) {
  return (definition: Definition) => adapter.read(definition, "target", (args, input) =>
    cluster.exec(pod, ["psql", "-h", "/var/run/postgresql", "-U", "verifier", "-d", "parity", ...args], input, 1_000_000));
}
