<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# P2 opt-in operation

- Artifact storage defaults to local files and the existing PostgreSQL receipt format. Set
  `TF4_ARTIFACT_STORE=azure`, `TF4_ARTIFACT_AZURE_ACCOUNT` and
  `TF4_ARTIFACT_AZURE_CONTAINER` on both the workers and readers for Azure Blob.
  Provision the private container and assign the Workload Identity data-plane access first.
  For MinIO or S3-compatible storage, use `TF4_ARTIFACT_STORE=s3`,
  `TF4_ARTIFACT_S3_ENDPOINT`, `TF4_ARTIFACT_S3_BUCKET` and optionally
  `TF4_ARTIFACT_S3_REGION`. Supply S3 credentials through the process environment.
  HTTP endpoints are only allowed on loopback.
- Before enabling object storage with runtime DDL disabled, provision
  `infra/postgres/30-artifact-index.sql` and grant the runtime role
  access. Retain the original store when replaying runs with remote pointers.
  Diagram files are also retained in the run directory for the existing Console.
- `TF4_TWIN_DOMAIN_CARDS=1` adds digest-linked cards to generation after schema
  salvage. The default does not change the prompt. The execution policy limit
  `domainContextTokens` bounds the additional cumulative model spend.
- Set `limits.maxParallelAgentRuns` in `TF4_EXECUTION_POLICY` on an
  admission-enabled worker to enable parallel sliced Step 6. The default is 1.
  A batch that crashes before its durable completion checkpoint fails closed
  rather than redispatching. Relaunch as a new reviewed run.

  The same setting enables parallel generation for frozen live conversion
  slices (range 1–32). Adjacent slices with no frozen unit, FK, track or file
  dependency run from the same candidate commit, in separate persisted AgentRun
  workspaces. TF4 reserves each turn's full token cap before dispatch and applies
  nonconflicting outputs as individual commits in frozen order. Actual Job
  concurrency also depends on the cluster AgentRun admission cap and available
  node capacity; this setting does not resize the node pool. Takeover-fenced,
  revised and wave-verified generations remain sequential, as do failed-step
  retries seeded from a previous run.

## Offline partition rehearsal

This is not a bootstrap migration. First rehearse on a dedicated PostgreSQL
copy initialized with the same graph extensions and DBOS schema as the target.
With writers stopped, a migration owner can load
`infra/postgres/40-partition-run-tables.sql` and run
`CALL pg_temp.tf4_partition_run_tables(false);` in the same session.
This copies and validates the rows while taking exclusive locks. Verify
reads, inserts, DBOS replay and index plans before opening traffic. To undo,
stop writers, load the procedure again and call it with `true`; it retains
writes made since partitioning. The SDK owns `dbos.operation_outputs` and
`dbos.workflow_events`; rehearse SDK upgrades separately. The procedure
rejects custom grants, triggers and inbound foreign keys rather than losing
them silently. Do not enable this based solely on the small local benchmark.
