<!-- Documents openmrs parity. -->
<!-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# OpenMRS parity: local generated twin promoted

## Promotion provenance

- Generation run: `openmrs-1796420225232`.
- Exact candidate: `267586279e851f8602cfda441f59e123d6c4f8b0`.
- Console replay and promotion: `openmrs-1796420867638`. Java and React
  compiled, the declared runtime contract passed, and all 10 twin checks
  passed before the workflow installed the candidate's unedited source and
  packaged JAR at `targets/openmrs-clinical`. The `promotion.json` receipt
  records the candidate and a healthy restart on port `18302`.
- Live browser check: `openmrs-live-1796420964327` passed login, registration,
  patient search, and vitals on `http://127.0.0.1:18302`.
  See `agent/001-target/output/workflow.json` and the registration, search, and
  vitals screenshots under that run.

This was a local synthetic-fixture cutover, not a patient-data migration.
The candidate's initial Flyway migration differs from the old target's, so
the new release uses a separate local PostgreSQL database. The previous
release and its database were preserved for rollback.

## Earlier parity baseline

Live evidence: `runs/openmrs-parity-1796391215177`. After correcting the
patient search and viewer registration payloads, **6 of 6 configured twin
checks passed on the first round**. Separately, both stacks passed clinical
writes and normalized database row comparisons. Authenticated clinical
browser workflows and identity equivalence are not covered by this result.

| Probe | Legacy | Generated | Result |
|---|---|---|---|
| Public FHIR R4 capability statement | 200 | 200 | Pass: `resourceType` and `fhirVersion` matched |
| Authenticated REST patient search | 200 | 200 | Pass: same result count for the no-match query |
| Anonymous FHIR patient read | 401 | 401 | Pass |
| Patient registration denial | 403 with a legacy API-seeded non-privileged user | 403 with Keycloak viewer token | Pass |
| Browser login entry | Reference login username visible | Enabled sign-in button visible | Pass for entry only |
| Patient row delta | 0 added / 0 removed / 0 changed | 0 added / 0 removed / 0 changed | Pass: no patient rows written by the viewer probe |

Tomcat's `localhost.*.log` recorded
`ResourceDoesNotSupportOperationException` in `DelegatingCrudResource.doGetAll`
for an unfiltered patient GET. With the same authenticated legacy session and
route, adding `q` gave 200; auth alone did not fix the unfiltered call.
The legacy API already supplied the OpenMRS ID type, Unknown Location,
Vitals encounter type, and Weight (kg) concept. The successful write probe
used those records and a valid OpenMRS ID check digit; no legacy binaries,
source files, database rows, or catalog data were changed directly.

## Positive clinical write probe

Evidence: `projects/openmrs-clinical-writes.ts` and
`runs/openmrs-parity-1796390818028/clinical-writes.log`. The legacy probe used
the documented local admin; the generated probe used a Keycloak clinician
service account. This verifies authorized paths, not identity equivalence.

| Probe | Legacy | Generated | Comparison |
|---|---|---|---|
| Synthetic registration | Person 201, Patient 201 | Patient 201 | 1 normalized person/identifier row added on each; 0 removed, 0 changed |
| Search for the created identifier | 200 | 200 | Same count; each included its newly created patient |
| Authenticated FHIR R4 Patient read | 200 | 200 | Each returned the newly registered patient with matching identifier, name, birth date, gender and resource type |
| Vitals encounter, weight 70.5 kg | 201 | 201 | 1 normalized encounter/observation row added on each; 0 removed, 0 changed |

The registration diff compares the shared identifier, gender, birth date,
name and preferred flag. The vitals diff compares the shared encounter
type, location and numeric observation. The fixture maps the legacy
Weight concept ID to a target UUID; the comparison excludes system-generated
IDs, audit actors, and timestamps.

Earlier run `openmrs-parity-1796390818028` passed 5 of 6 checks. Tomcat
logged `ConversionException: The person property is missing` for the
empty viewer registration payload. With a valid legacy person reference
created through the legacy API, and the equivalent inline person on the
target, both stacks returned 403. The expected status was not changed.

For the local fixture, configure the Keycloak issuer and viewer/clinician
client IDs and secrets via the environment variables in
`playbooks/openmrs-to-spring-boot-react.yaml`, and set
`OPENMRS_LEGACY_CLINICIAN_AUTH` to the legacy fixture Basic authorization
header. Run `node --import tsx projects/openmrs-twin.ts` from the repo root
with the local stacks and the generation receipt present. Run
`node --import tsx projects/openmrs-clinical-writes.ts` separately for the
positive writes. Use only synthetic fixture databases.

Real Java 21/Maven `test-compile` and React `npm run build` both passed.
The schema graph recorded 112 nodes and 376 edges in PostgreSQL. The separate
FHIR module decompilation used the SHA-256-verified Vineflower JAR.

Legacy and generated instances were started against their separate MySQL and
PostgreSQL databases. Local demo endpoints: legacy `127.0.0.1:18300`,
Keycloak `127.0.0.1:18301`, generated `127.0.0.1:18302`.

Console-generated candidates must pass compilation, the static runtime contract in
`projects/openmrs.yaml`, and the four authenticated parity gates before promotion.
The contract receipt is `contract.json` in the run directory. The static check
looks for literal configuration bindings, migration table definitions, and browser
test IDs; it does not replace the live checks.

Promotion requires `TF4_OPENMRS_RESTART_EXECUTABLE` in the console worker environment.
Set it to the trusted local service-manager executable. It receives the installed
target directory and port `18302`, and must restart the packaged JAR using the service's
configured runtime environment. Do not put service credentials in the executable or
its arguments. The workflow installs the candidate's tracked source and validated
JAR, checks liveness, and restores the previous directory and invokes the same restart
executable if cutover fails. Configure the service manager to support both releases
before enabling cutover.

## Matched-account and browser follow-up

Crossplane run `clinical-browser-1796394570584` used private pod-loopback
relays and a temporary Kubernetes Secret with runtime-generated clinician
credentials. The legacy and generated browsers both completed login,
registration, patient search, and a weight entry of 70.5 kg. Legacy also
started the visit required by its vitals form. The browser receipt reports
**5/5 legacy phases and 4/4 generated phases**. The generated sign-in
worked without changes to the generated application.

The fixture created matching clinician and viewer accounts through the
legacy REST and Keycloak admin APIs. The authenticated authorization matrix
passed **4/4 role/stack combinations**:

| Role | Search (legacy / generated) | Registration (legacy / generated) | Vitals (legacy / generated) |
|---|---|---|---|
| Clinician | 200 / 200, patient found | 201 / 201 | 201 / 201 |
| Viewer | 200 / 200, patient found | 403 / 403 | 403 / 403 |

The viewer needed read-only access to concepts on legacy so the encounter
request could resolve its observation concept and reach the write permission
check. Without that privilege, legacy returned 500 while decoding the
request. No legacy application source was changed.

See `workflow.json` and `authorization.json` in
`runs/clinical-browser-1796394570584/`. Screenshots and individual receipts
are in `agent/001-legacy/output/` and `agent/002-target/output/`.
Reproduce with `node --import tsx projects/openmrs-stagehand.mjs` using
the local synthetic stacks, a rebuilt controller-browser image, and
`OPENMRS_LEGACY_ADMIN_AUTH` supplied through the environment.

This matrix covers the three operations above, not all OpenMRS permissions.
Before cutover, widen authenticated FHIR payload coverage. The authenticated Patient read comparison does
not cover FHIR search bundles, coding systems, or other resource types. The generated starter is a subset of OpenMRS;
see its README for excluded features.
