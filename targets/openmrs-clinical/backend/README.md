<!-- Documents backend. -->
<!-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Clinical backend

This Java 21 / Spring Boot 3.5.8 slice implements a subset of OpenMRS 2.4 / Reference Application 2.12 REST and FHIR R4. Both APIs use the same PostgreSQL patient UUIDs and data. This is a fresh schema, not an in-place migration of an OpenMRS database. It does not import legacy users or patients, implement the full OpenMRS privilege model, or provide production clinical audit trails.

## Deployment

Use Maven with Java 21 and supply all configuration through the deployment environment. Dependency and standard plugin versions come from the pinned Spring Boot parent.

| Variables | Meaning |
| --- | --- |
| `SERVER_ADDRESS`, `PORT` | HTTP listener address and port. |
| `PUBLIC_ORIGIN` | Externally visible browser origin. Use HTTPS in production and omit the trailing slash. Also used for FHIR links and to restrict CORS. |
| `ISSUER_URI`, `API_AUDIENCE` | Exact OIDC issuer URL and required API audience. Configure the provider to emit this audience in **access tokens**. The issuer discovery and signing keys must be reachable from the backend. |
| `OIDC_CLIENT_ID` | Public browser client ID; configure authorization code flow with PKCE and the exact redirect URI `${PUBLIC_ORIGIN}/oidc/callback`. No client secret belongs in the browser. |
| `VIEWER_REALM_ROLE`, `CLINICIAN_REALM_ROLE` | Distinct, case-sensitive names in the access token's `realm_access.roles` array. Both roles can read; only the clinician can create. |
| `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME`, `SPRING_DATASOURCE_PASSWORD` | PostgreSQL JDBC URL and runtime account. |
| `SPRING_FLYWAY_USER`, `SPRING_FLYWAY_PASSWORD` | Independent migration account for the same database and schema. |

Provision the database and schema before deploying. Let the migration account own Flyway-managed objects. Grant the runtime account `USAGE` on the schema, `SELECT` on the clinical and reference tables, and `INSERT` on the five clinical tables (not on reference data or Flyway history). If using a non-default schema, make it the effective schema for both roles, including in the JDBC configuration. Hibernate validates the schema rather than creating it. Use deployment-managed secrets; no credentials are shipped. Protect clinical data at the edge and avoid recording PHI-bearing query strings or request payloads in proxy logs.

To package the backend alongside the browser slice, the staging driver supplies `web/dist/index.html` and runs Maven from `backend` with `-Pproduction package`. The profile places `../web/dist` at the application's static resource root and does not build the browser itself. `GET /` serves the packaged index. `GET /oidc/callback` forwards to the same index without a redirect, keeping the callback query string in the browser URL. Use `/assets/` for built browser assets. `GET /actuator/health` is an anonymous process liveness check; its status does not assert that the database or identity provider is ready.

## Browser handoff

`GET /api/config` is public and returns `issuer`, `clientId`, `publicOrigin`, `redirectUri`, `audience`, `viewerRole`, and `clinicianRole`. Send `Authorization: Bearer <access-token>` on protected calls. Treat control visibility as UX only; authorization is enforced on the server. Browser controls and `data-testid` attributes belong to the React slice under `web/src`, not this backend.

## OpenMRS REST

Routes below are relative to `/ws/rest/v1`. Use `application/json` for request and response bodies.

| Method and path | Access | Behavior |
| --- | --- | --- |
| `GET /patient?q=…` | Viewer or clinician | Case-insensitive contains search over identifier, given name, family name, or given plus family name. Returns `{"results":[…]}`. `startIndex` defaults to 0, `limit` defaults to 50 (max 100). Omit `q` to list. `v=ref` returns UUID, display, and self link; `v=default` or `v=full` includes person and identifiers. |
| `GET /patient/{uuid}` | Viewer or clinician | Returns UUID, display, person (gender, birthdate, names and preferred name), and identifiers. |
| `POST /patient` | Clinician | Registers a patient atomically. Returns `201`, a relative `Location`, and the patient representation. |
| `GET /encounter/{uuid}` | Viewer or clinician | Returns patient, type, location, time, and numeric observations with concepts and units. |
| `POST /encounter` | Clinician | Records a vital encounter atomically. Returns `201`, a relative `Location`, and the encounter representation. |
| `GET /location`, `GET /patientidentifiertype`, `GET /encountertype`, `GET /concept` | Viewer or clinician | Reference lists (`{"results":[…]}`) with `uuid`, `name`, and `display`. Identifier types include `systemUri` and `locationRequired`; concepts include `unit`. Uses the same `startIndex` and `limit` defaults and limits as patient search. |

Patient registration body (replace all placeholders with form values and reference UUIDs):

```json
{
  "person": {
    "gender": "F",
    "birthdate": "<YYYY-MM-DD>",
    "names": [{"givenName": "<given name>", "familyName": "<family name>", "preferred": true}]
  },
  "identifiers": [{
    "identifier": "<identifier>",
    "identifierType": "<identifier-type UUID>",
    "location": "<location UUID>",
    "preferred": true
  }]
}
```

Gender values are `M`, `F`, `O`, `U` (or their unabbreviated names). One to ten names and identifiers are required. At most one of each may be marked preferred; otherwise the first is preferred. Identifier location may be omitted when the type does not require it. Identifier values are unique within a type across locations. Duplicate writes return `409`.

Vital encounter body:

```json
{
  "patient": "<patient UUID>",
  "encounterType": "<encounter-type UUID>",
  "location": "<location UUID>",
  "obs": [{"concept": "<weight concept UUID>", "value": 72.5}]
}
```

Include one to fifty observations. Send positive numeric values in the configured concept unit; the server does not convert units. `encounterDatetime` is optional and defaults to the server's current instant; when supplied, use an ISO offset date-time (including `Z` or OpenMRS-style `+0000`). An optional observation `person` UUID must equal the encounter patient. Invalid submissions return `400`, missing read targets return `404`, and authentication/authorization failures return `401`/`403`.

## FHIR R4

Routes below are relative to `/ws/fhir2/R4`. Both `Accept: application/fhir+json` and `Accept: application/json` return the same FHIR resource with the negotiated content type. XML is not supported.

| Method and path | Access | Resource |
| --- | --- | --- |
| `GET /metadata` | Anonymous | `CapabilityStatement` advertising Patient read and search. |
| `GET /Patient/{id}` | Viewer or clinician | `Patient`, using the OpenMRS patient UUID as its logical ID. |
| `GET /Patient` | Viewer or clinician | `Bundle` with `type: searchset`, total, and paging links. Supports `_id`, `name` (case-insensitive prefix), and `identifier` (`value`, `system\|value`, `system\|`, or `\|value`). Filters combine with AND; use at most one of each. |

Use `_count` for page size (default 50, maximum 100, zero for count only). Follow `Bundle.link` for paging; `_page` is a zero-based implementation detail. Stored identifiers always have a system, so a token of the form `|value` (no system) matches none. FHIR application errors return `OperationOutcome` when one of the supported JSON formats is acceptable.

## Schema and reference data

The Flyway migration creates empty tables. After migration, a provisioning account should insert the deployment's real reference dictionary, with stable UUIDs:

| Table | Provisioned columns |
| --- | --- |
| `location` | `uuid`, `name` |
| `patient_identifier_type` | `uuid`, `name`, `system_uri` (FHIR identifier namespace URI), `location_required` |
| `encounter_type` | `uuid`, `name` |
| `vital_concept` | `uuid`, `name`, `unit` (e.g. `kg` for weight) |

The clinical tables retain these projections: `patient(uuid, gender, birthdate)`, `patient_name(patient_uuid, given_name, family_name, preferred)`, `patient_identifier(patient_uuid, identifier, preferred)`, `encounter(uuid, patient_uuid, encounter_type_uuid, location_uuid)`, and `obs(encounter_uuid, concept_uuid, value_numeric)`. Foreign keys bind the patient, encounter, and provisioned references; no patients or reference UUIDs are seeded by this repository.
