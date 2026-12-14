<!-- Documents opt-in cluster launch admission. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Cluster admission

Admission is off unless `TF4_CLUSTER_ADMISSION=1`. Each Console and dedicated worker still uses its own `TF4_DATABASE_URL`. The shared coordinator is a separate PostgreSQL database. Console writes a FIFO launch record; a worker starts relaying only after it has launched DBOS and registered its queue. It enqueues into its own database with its actual application version. A reserved launch retains the same workflow ID across retries and is cleared only after the enrolled inventory can see the workflow.

## Configuration

1. Apply `infra/aks/admission.sql` to the coordinator database as the migration owner. Seed the singleton policy with positive `project_cap` and `agent_cap` values and one scope ID per enrolled pair, such as `legacy-live` and `twin-isolated`. Use a non-owner runtime account: grant SELECT on the policy, SELECT/INSERT/UPDATE on the launch table, USAGE on its identity sequence, and SELECT/INSERT/DELETE on the AgentRun reservation table. Keep UPDATE on the policy with operators only.
2. Set `TF4_ADMISSION_SCOPES` identically in each enrolled Console and worker. This is a JSON array of objects with `id`, `namespace` and `inventoryEnv`. Use the actual AgentRun namespace for each pair, and a distinct inventory environment key (prefixed `TF4_ADMISSION_INVENTORY_`) per pair. Set `TF4_ADMISSION_SCOPE` to the local pair's ID. Internal operators can use the disabled initial enrollment example under `infra/aks/`.
3. Inject `TF4_ADMISSION_DATABASE_URL` and the inventory DSNs through deployment Secrets. Each inventory DSN must point to its pair's primary DBOS database using an account granted only CONNECT, USAGE on schema `dbos`, and SELECT on the workflow identity/name/status columns of `dbos.workflow_status`. The worker needs only list access to AgentRuns in the other enrolled namespaces; use namespaced RoleBindings. Allow only the required Postgres destinations from the enrolled Console and worker pods. Never add unrestricted namespace or Internet egress.
4. Install the new images using the existing worker rollout guard. Keep workers with unfinished workflows on their current versions. Enable admission for all enrolled launch paths together; don't use legacy Console or CLI launches to bypass the queue. No default manifest is changed.

PENDING, ENQUEUED, and DELAYED top-level conversion and twin workflows count as occupied slots, including those submitted before admission was enabled. Each such run takes one slot. Terminal workflows are not paused, restarted or modified. Pending AgentRun objects count until terminal or removed; the AgentRun cap applies only to new admitted workflows, not to preexisting ones. New launches also wait if an enrolled workflow or Kubernetes inventory cannot be read. A missing worker at the head of the queue holds subsequent launches rather than allowing them to jump it.

**Rolling a worker:** Set its scope in `held_scopes` and let the existing version drain. Update that policy under the same transaction advisory lock the relay uses:

```sql
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('tf4:cluster-admission:launch', 0));
UPDATE public.tf4_admission_config SET held_scopes = ARRAY['twin-isolated'] WHERE singleton;
COMMIT;
```

Preserve other scopes already held when updating the array. Run the unchanged worker rollout guard before replacing the worker. Remove the scope from `held_scopes` under the same lock after the replacement is ready. Coordinator-only queued work does not block that rollout. On rollback, first hold all enrollments and retain the coordinator data. Keep a compatible worker until already-dispatched runs finish. Disabling admission does not drain or delete the durable queue; re-enable it to resume queued launches. Do not remove the coordinator schema until all retained launches have been accounted for.

An AgentRun reservation is retained after an ambiguous apply error and is reconciled once the object is observed. If the object was never created and the admitted run won't retry it, an operator can remove its reservation after verifying no apply is in flight and no AgentRun exists. Don't expire these records by elapsed time alone.

For a dedicated worker, configure its current `TF4_WORKER_VERSION` on the Console to expose version-checked resume and checkpoint rewind of existing runs. Promotion that creates a new twin run goes through the admission queue. Fork-based retry is unavailable in enqueue-only mode; it must not start an unadmitted run.

**Retry from failed step** is separate from rewind. An approver can use it on an interactive remote conversion that recorded the frozen Step 5 review and a clean failed generation slice or final verification checkpoint. The Console launches a new run through the normal admission path. The worker verifies the frozen review, asset/configuration digests, source and candidate commits, completed slice ledger and budget receipts. It reuses the reviewed decisions and replay mappings, opens a fresh legacy browser, and asks again for any candidate-specific mutation approval. Build, architecture, live parity and publication still run against the new run and its exact candidate. The previous run is unchanged.

Runs that failed before recovery receipts were introduced, failures outside generation or final verification, and runs with changed frozen inputs require a new review. This action does not cover the separate twin Golden Master workflow. It does not bypass corporate sign-in or the initial operator review.

This uses the enqueue-only pattern and workflow-side preflight from #62, superseding its direct Console enqueue path in admission mode. The #61 namespace priority guard is not the cluster scheduler: ordering here is strict FIFO, with no additional priority class.

## Local kind demonstration

Run `bash tests/fixtures/cluster-admission-kind.sh` against the disposable `kind-tf4-verify` context. It starts three DBOS databases, three versioned fixture workers and the real Console. The first two projects reach PENDING and the third stays in the coordinator through replacement of both its Console and worker Pods. Forward the Console Pod's port 18306 and open `/?run=admission-three` to capture the waiting notice. Then run the script with `finish` to finish the first fixture run and confirm the third is automatically admitted.
