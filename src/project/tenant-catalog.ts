// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { Client } from "pg";
import { stringify } from "yaml";
import { z } from "zod";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { twinPlaybookSchema } from "../../modules/twin-browser-api/playbook.ts";
import { twinProjectSchema } from "../engine/twin-project.ts";
import { databaseUrlFromEnv } from "../esb/dbos.ts";
import { playbookSchema } from "../playbook/schema.ts";
import { architectureContract } from "./architecture.ts";
import { projectSchema } from "./schema.ts";

export const catalogTenant = z.string().max(63).regex(/^tf4-tenant-[a-z0-9]+(?:-[a-z0-9]+)*$/);
const projectId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const playbookId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const project = z.union([projectSchema, twinProjectSchema]);
const playbook = z.union([playbookSchema, twinPlaybookSchema]);
export const playbookRevision = z.number().int().min(0).max(2147483647);
export const playbookDigest = z.string().regex(/^[a-f0-9]{64}$/);
const isoSql = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const stored = z.object({ definition: z.unknown(), threshold: z.object({ revision: playbookRevision, minSsim: z.number().nullable(), by: z.string(), at: z.string() }).nullable() });
const current = z.object({ revision: playbookRevision, definition: playbook });
const receipt = z.object({ revision: playbookRevision, previousDigest: playbookDigest, digest: playbookDigest, adoptedAt: z.string() });
export const revisionContents = (definition: unknown) => stringify(definition, { sortMapEntries: true });
export const revisionDigest = (definition: unknown) => createHash("sha256").update(revisionContents(definition)).digest("hex");
/** Digest of a project's stored definition: the effective parity threshold is not part of it. */
export function rawProjectDigest(definition: object) {
  const { parityThreshold: _threshold, ...stored } = definition as Record<string, unknown>;
  void _threshold;
  return revisionDigest(stored);
}
export const projectArchitectureImport = z.strictObject({
  project: projectId,
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
  architecture: architectureContract,
});

function checkedBook(value: unknown, id: string) {
  const definition = playbook.parse(value);
  if (definition.id !== id) throw new Error("Tenant playbook ID mismatch.");
  return definition;
}

export function tenantCatalog(configuredNamespace: string, databaseUrl = databaseUrlFromEnv()) {
  const tenant = catalogTenant.parse(configuredNamespace);
  async function query(sql: string, values: (string | null)[]) {
    const db = new Client({ ...databaseConnection(databaseUrl), ...databaseLimits() });
    await db.connect();
    try { return await db.query<{ definition: unknown }>(sql, [tenant, ...values]); }
    finally { await db.end(); }
  }
  async function readProject(id: string) {
    const { rows } = await query(`SELECT jsonb_build_object('definition', p.definition, 'threshold', (
        SELECT jsonb_build_object('revision', t.revision, 'minSsim', t.min_ssim, 'by', t.actor, 'at', to_char(t.set_at AT TIME ZONE 'UTC', '${isoSql}'))
        FROM public.tf4_project_parity_thresholds t WHERE (t.tenant_id, t.project_id) = (p.tenant_id, p.project_id)
        ORDER BY t.revision DESC LIMIT 1)) AS definition
      FROM public.tf4_projects p WHERE p.tenant_id = $1 AND p.project_id = $2`, [projectId.parse(id)]);
    if (!rows[0]) return;
    const { definition: raw, threshold } = stored.parse(rows[0].definition);
    const { parityThreshold: _stored, ...base } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    void _stored;
    const definition = project.parse(threshold?.minSsim == null ? base : { ...base, parityThreshold: { minSsim: threshold.minSsim, by: threshold.by, at: threshold.at } });
    if (definition.name !== id) throw new Error("Tenant project ID mismatch.");
    return { project: definition, revision: threshold?.revision ?? 0 };
  }
  return {
    async createProject(input: unknown, initialPlaybook?: unknown) {
      const definition = project.parse(input);
      const book = initialPlaybook === undefined ? undefined : playbook.parse(initialPlaybook);
      const values = [definition.name, JSON.stringify(definition)];
      const insert = "INSERT INTO public.tf4_projects (tenant_id, project_id, definition) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING";
      const result = book ? await query(`WITH created AS (${insert} RETURNING tenant_id, project_id)
        INSERT INTO public.tf4_playbooks (tenant_id, project_id, playbook_id, definition)
        SELECT tenant_id, project_id, $4, $5::jsonb FROM created`, [...values, book.id, JSON.stringify(book)]) : await query(insert, values);
      return result.rowCount === 1;
    },
    async projectIds() {
      const { rows } = await query("SELECT project_id AS definition FROM public.tf4_projects WHERE tenant_id = $1 ORDER BY project_id", []);
      return rows.map(row => projectId.parse(row.definition));
    },
    async playbookIds(owner: string) {
      const { rows } = await query("SELECT playbook_id AS definition FROM public.tf4_playbooks WHERE tenant_id = $1 AND project_id = $2 ORDER BY playbook_id", [projectId.parse(owner)]);
      return rows.map(row => playbookId.parse(row.definition));
    },
    async project(id: string) {
      return (await readProject(id))?.project;
    },
    /** Appends a parity threshold revision (null resets to the playbook default) when the project still has the reviewed digest. */
    async setProjectParityThreshold(id: string, expectedDigest: string, minSsim: number | null, actor: string) {
      const owner = projectId.parse(id), expected = playbookDigest.parse(expectedDigest), by = z.string().min(1).max(128).parse(actor);
      const current = await readProject(owner);
      if (!current || !projectSchema.safeParse(current.project).success || revisionDigest(current.project) !== expected) return;
      const { rows } = await query(`INSERT INTO public.tf4_project_parity_thresholds (tenant_id, project_id, revision, min_ssim, previous_digest, actor)
        SELECT p.tenant_id, p.project_id, $3::integer + 1, $4::double precision, $5, $6
        FROM public.tf4_projects p WHERE (p.tenant_id, p.project_id) = ($1, $2)
          AND $3::integer = COALESCE((SELECT max(revision) FROM public.tf4_project_parity_thresholds
            WHERE (tenant_id, project_id) = ($1, $2)), 0)
        ON CONFLICT DO NOTHING RETURNING to_char(set_at AT TIME ZONE 'UTC', '${isoSql}') AS definition`,
      [owner, String(current.revision), minSsim === null ? null : String(minSsim), expected, by]);
      if (!rows[0]) return;
      const { parityThreshold: _previous, ...rest } = current.project as Record<string, unknown>;
      void _previous;
      const at = z.string().parse(rows[0].definition);
      const next = projectSchema.parse({ ...rest, ...(minSsim !== null && { parityThreshold: { minSsim, by, at } }) });
      return { digest: revisionDigest(next), at };
    },
    async installProjectArchitecture(input: unknown, expectedDigest: string) {
      const { project: id, sourceCommit, architecture } = projectArchitectureImport.parse(input);
      const expected = playbookDigest.parse(expectedDigest);
      const { rows } = await query("SELECT definition FROM public.tf4_projects WHERE tenant_id = $1 AND project_id = $2", [id]);
      const raw = rows[0]?.definition;
      const checked = projectSchema.safeParse(raw);
      if (!checked.success || checked.data.name !== id || checked.data.source.commit !== sourceCommit ||
          checked.data.architecture || rawProjectDigest(checked.data) !== expected) return false;
      const result = await query(`UPDATE public.tf4_projects
        SET definition = jsonb_set(definition, '{architecture}', $4::jsonb)
        WHERE tenant_id = $1 AND project_id = $2 AND definition = $3::jsonb AND NOT (definition ? 'architecture')`,
      [id, JSON.stringify(raw), JSON.stringify(architecture)]);
      return result.rowCount === 1;
    },
    async createPlaybook(owner: string, input: unknown) {
      const definition = playbook.parse(input);
      const result = await query("INSERT INTO public.tf4_playbooks (tenant_id, project_id, playbook_id, definition) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT DO NOTHING",
        [projectId.parse(owner), playbookId.parse(definition.id), JSON.stringify(definition)]);
      return result.rowCount === 1;
    },
    async playbook(owner: string, id: string, revision = 0) {
      const values = [projectId.parse(owner), playbookId.parse(id)];
      const { rows } = revision === 0
        ? await query("SELECT definition FROM public.tf4_playbooks WHERE tenant_id = $1 AND project_id = $2 AND playbook_id = $3", values)
        : await query("SELECT definition FROM public.tf4_playbook_revisions WHERE tenant_id = $1 AND project_id = $2 AND playbook_id = $3 AND revision = $4",
          [...values, String(playbookRevision.parse(revision))]);
      const row = rows[0];
      return row && checkedBook(row.definition, id);
    },
    async currentPlaybook(owner: string, id: string) {
      const { rows } = await query(`SELECT jsonb_build_object('revision', coalesce(r.revision, 0), 'definition', coalesce(r.definition, p.definition)) AS definition
        FROM public.tf4_playbooks p LEFT JOIN LATERAL (
          SELECT revision, definition FROM public.tf4_playbook_revisions
          WHERE (tenant_id, project_id, playbook_id) = (p.tenant_id, p.project_id, p.playbook_id)
          ORDER BY revision DESC LIMIT 1
        ) r ON true WHERE p.tenant_id = $1 AND p.project_id = $2 AND p.playbook_id = $3`, [projectId.parse(owner), playbookId.parse(id)]);
      if (!rows[0]) return;
      const row = current.parse(rows[0].definition);
      return { revision: row.revision, definition: checkedBook(row.definition, id) };
    },
    async adoptPlaybook(owner: string, id: string, expected: { revision: number; digest: string }, input: unknown, actor: string) {
      const definition = checkedBook(input, id);
      const digest = revisionDigest(definition);
      if (digest === expected.digest) return;
      const values = [projectId.parse(owner), playbookId.parse(id), String(playbookRevision.parse(expected.revision)),
        JSON.stringify(definition), playbookDigest.parse(expected.digest), digest, z.string().min(1).max(128).parse(actor)];
      const { rows } = await query(`WITH adopted AS (
        INSERT INTO public.tf4_playbook_revisions
          (tenant_id, project_id, playbook_id, revision, definition, previous_digest, digest, actor)
        SELECT p.tenant_id, p.project_id, p.playbook_id, $4::integer + 1, $5::jsonb, $6, $7, $8
        FROM public.tf4_playbooks p WHERE (p.tenant_id, p.project_id, p.playbook_id) = ($1, $2, $3)
          AND $4::integer = COALESCE((SELECT max(revision) FROM public.tf4_playbook_revisions
            WHERE (tenant_id, project_id, playbook_id) = ($1, $2, $3)), 0)
        ON CONFLICT DO NOTHING RETURNING revision, previous_digest, digest, adopted_at
      ) SELECT jsonb_build_object('revision', revision, 'previousDigest', previous_digest,
        'digest', digest, 'adoptedAt', adopted_at) AS definition FROM adopted`, values);
      return rows[0] && receipt.parse(rows[0].definition);
    },
  };
}
