// Implements nfr seed.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client, escapeIdentifier } from "pg";
import { observedSchema, type legacyTorqueSchema } from "../checks/legacy-torque-schema.ts";

/** Describes torque Contract. */
export type TorqueContract = Awaited<ReturnType<typeof legacyTorqueSchema>>;
const types = {
  text: ["text", "'fixture'"], decimal: ["numeric", "1"], integer: ["bigint", "1"],
  temporal: ["timestamp", "TIMESTAMP '2000-01-01 00:00:00'"], boolean: ["boolean", "false"], binary: ["bytea", "decode('00', 'hex')"],
} as const;

/** Returns generated Seed Statements. */
export function generatedSeedStatements(contract: TorqueContract) {
  const tables = observedSchema.parse(contract.tables.map(({ name, columns }) => ({
    name, columns: columns.map(({ name, type, primary, foreign }) => ({ name, type, primary, foreign })),
  })));
  const quote = (name: string) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(name)) throw new Error("Unsupported fixture identifier.");
    return escapeIdentifier(name.toLowerCase());
  };
  return tables.flatMap(table => {
    const name = quote(table.name);
    const keys = table.columns.filter(column => column.primary).map(column => quote(column.name));
    const columns = table.columns.map(column => `${quote(column.name)} ${types[column.type][0]}`);
    if (keys.length) columns.push(`PRIMARY KEY (${keys.join(", ")})`);
    return [
      `CREATE TABLE IF NOT EXISTS ${name} (${columns.join(", ")})`,
      `INSERT INTO ${name} VALUES (${table.columns.map(column => types[column.type][1]).join(", ")})`,
    ];
  });
}

/** Returns provision Generated Seed. */
export async function provisionGeneratedSeed(port: number, password: string, contract: TorqueContract) {
  const sql = generatedSeedStatements(contract);
  const client = new Client({ host: "127.0.0.1", port, user: "tf4_fixture", database: "tf4_fixture", password,
    connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query("BEGIN");
    for (const statement of sql) await client.query(statement);
    await client.query("COMMIT");
  } finally { await client.end(); }
}
