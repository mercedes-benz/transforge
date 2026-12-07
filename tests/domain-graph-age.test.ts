// Tests domain graph age.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "pg";
import { relationType } from "../modules/graph-domain-builder/age.ts";
import { graphEmbedder, localDimensions, localModel, trigramEmbedding } from "../modules/graph-domain-builder/embedding.ts";
import { PostgresGraph } from "../modules/graph-domain-builder/index.ts";
import { defaultDatabaseUrl } from "../src/esb/dbos.ts";

test("AGE maps declared graph relations without inferring unknown relationships", () => {
  for (const label of ["CALLS", "READS_TABLE", "MUTATES_STATE", "PROTECTED_BY_ROLE"]) assert.equal(relationType(label), label);
  assert.equal(relationType("foreign key"), "RELATES_TO");
});

test("graph embeddings use deterministic local trigrams only when the model is unset", async () => {
  const input = "Patient encounter";
  const expected = trigramEmbedding(input);
  assert.ok(expected);
  assert.equal(expected.values.length, localDimensions);
  assert.deepEqual(await graphEmbedder()("PATIENT encounter"), expected);
  assert.equal(await graphEmbedder()(""), undefined);
  let calls = 0;
  const unavailable = graphEmbedder("example-embed", async (model, text) => {
    assert.equal(model, "example-embed");
    assert.equal(text, input);
    calls++;
    throw new Error("HTTP 404");
  });
  await assert.rejects(unavailable(input), /HTTP 404/);
  await assert.rejects(unavailable(input), /HTTP 404/);
  assert.equal(calls, 2);
  await assert.rejects(graphEmbedder("")(input), /must name a deployment/);
  assert.deepEqual(await graphEmbedder("example-embed", async () => [1, 0])(input),
    { model: "codex:example-embed", values: [1, 0] });
  await assert.rejects(graphEmbedder("example-embed", async () => { throw new Error("HTTP 401"); })(input), /HTTP 401/);
});

test("Postgres stores scoped AGE edges and leaves uncomputed embeddings null", { skip: process.env.TF4_AGE !== "1" }, async () => {
  const store = new PostgresGraph(defaultDatabaseUrl);
  const db = new Client({ connectionString: defaultDatabaseUrl });
  await db.connect();
  try {
    const nodes = [{ id: "origin", kind: "api", name: "Bob's endpoint" }, { id: "target", kind: "table", name: "example" }];
    const links = ["CALLS", "READS_TABLE", "MUTATES_STATE", "PROTECTED_BY_ROLE", "foreign key"]
      .map(label => ({ from: "origin", to: "target", label }));
    const graph = { nodes, links };
    await store.save("age-fixture-first", graph);
    await store.save("age-fixture-second", graph);
    assert.deepEqual(await store.load("age-fixture-first"), graph);
    await db.query("LOAD 'age'");
    await db.query("SET search_path = ag_catalog, public");
    const readTypes = async () => (await db.query<{ kind: string }>(`SELECT kind::text FROM ag_catalog.cypher('tf4_domain_graph', $$
      MATCH (:DomainVertex {run_id: 'age-fixture-first'})-[edge]->() RETURN type(edge)
    $$) AS (kind ag_catalog.agtype) ORDER BY kind`)).rows.map(({ kind }) => kind);
    const expected = ["CALLS", "MUTATES_STATE", "PROTECTED_BY_ROLE", "READS_TABLE", "RELATES_TO"];
    assert.deepEqual(await readTypes(), expected);
    await store.save("age-fixture-first", { nodes, links: [] });
    assert.deepEqual(await readTypes(), []);
    const { rows } = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM ag_catalog.cypher('tf4_domain_graph', $$
      MATCH (:DomainVertex {run_id: 'age-fixture-second'})-[edge]->() RETURN edge
    $$) AS (edge ag_catalog.agtype)`);
    assert.equal(rows[0]?.count, links.length);
    const embeddings = await db.query("SELECT embedding, embedding_model FROM public.tf4_domain_graphs WHERE run_id = $1", ["age-fixture-second"]);
    assert.deepEqual(embeddings.rows, [{ embedding: null, embedding_model: null }]);
    assert.equal(await store.backfill(), 2);
    assert.deepEqual(await readTypes(), []);
    await store.save("age-fixture-unrelated", { nodes: [{ id: "lamp", name: "lighting fixture", kind: "product" }], links: [] });
    assert.equal(await store.backfillEmbeddings(graphEmbedder()), 3);
    assert.equal(await store.backfillEmbeddings(graphEmbedder()), 0);
    const query = trigramEmbedding("example table foreign key");
    assert.ok(query);
    const ranked = await store.similar(query);
    assert.equal(ranked[0]?.run_id, "age-fixture-second");
    assert.ok(ranked[0]!.similarity > ranked.at(-1)!.similarity);
    assert.deepEqual(await store.similar({ ...query, model: "other-model" }), []);
    const stored = await db.query("SELECT embedding_model, vector_dims(embedding) AS dimension FROM public.tf4_domain_graphs WHERE run_id = $1",
      ["age-fixture-second"]);
    assert.deepEqual(stored.rows, [{ embedding_model: localModel, dimension: localDimensions }]);
    const model = "codex:text-embedding-3-large";
    const remote = graphEmbedder("text-embedding-3-large", async (_model, text) =>
      [text.includes("lighting") ? 0 : 1, 1, ...Array<number>(3070).fill(0)]);
    assert.equal(await store.backfillEmbeddings(remote, model), 3);
    assert.equal(await store.backfillEmbeddings(remote, model), 0);
    assert.deepEqual(await store.similar(query), []);
    const halfvec = await remote("example table");
    assert.ok(halfvec);
    assert.equal((await store.similar(halfvec))[0]?.similarity, 1);
  } finally { await db.end(); }
});
