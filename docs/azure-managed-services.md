<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Azure managed service setup

`infra/terraform/managed-services.tf.example` is an opt-in template using the
existing pinned Terraform and AzureRM provider. It requires an existing VNet,
delegated database subnet, linked private DNS zones and AKS OIDC issuer. It
does not change the default Terraform plan. OpenAI and Blob use private
endpoints; PostgreSQL uses VNet integration and requires TLS. Blob provisioning
does not enable the application artifact backend.

For PostgreSQL, set `TF4_DATABASE_URL` to a PostgreSQL URL with the server's
standard `.postgres.database.azure.com` hostname, login and database. Use
private DNS to reach the server without replacing that hostname. The runtime
always verifies the server certificate; omit URL options or use
`sslmode=verify-full`. Set `TF4_AZURE_POSTGRES_AUTH=entra` and omit the URL
password for Workload Identity authentication. Provide the worker/Console
identity separately from the model identity, provision its PostgreSQL login
and grants as an administrator, and provision the database before launch.
The pod must receive `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
`AZURE_FEDERATED_TOKEN_FILE` from its Workload Identity configuration.
Password authentication is supported by the client for externally managed
servers that enable it; the Terraform template defaults to Entra-only.

For the graph store, verify support for AGE (`age`) and pgvector (`vector`)
on the chosen Flexible Server version and region. Add both to the server
parameter `azure.extensions` before running `infra/postgres/10-domain-graph.sql`
as the database administrator; the migration reports unavailable or
non-allow-listed extensions before changing the schema. Keep `vector` in
`public` and install the AGE provisioner with `infra/postgres/20-age-provisioner.sql`
using an administrator that can delegate the provisioner role and extension
permissions. Do not grant the worker DDL or direct graph catalog access. AGE
queries initialize through a schema-qualified function rather than `LOAD 'age'`.

For Codex, annotate the dedicated `tf4-azure-openai` service account in the
agent namespace with `azure.workload.identity/client-id` set to the module's
`agent_client_id`. Set `agent_service_account` to that same name when creating
the federated credential. The AKS composition labels only the selected Codex
pods for Workload Identity injection; it does not reference the model Secret
for those pods. Configure the dispatcher with
`TF4_MODEL_PROVIDER=azure-openai`, `TF4_AZURE_OPENAI_ENDPOINT` (bare HTTPS
account URL), `TF4_AZURE_OPENAI_PRIMARY` and `TF4_AZURE_OPENAI_SECONDARY`
(deployment names). Keep the deployments aligned with the selected Codex
models. Embedding, sign-in vision and browser-controller model calls keep their
existing provider configuration. Ensure private DNS and restricted egress
permit the approved Azure OpenAI account and Microsoft Entra token endpoint.
If running the model preflight from a worker, that worker also needs an
identity authorized to call the deployment; its probe does not use an API key.
