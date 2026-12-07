// Implements openmrs clinical writes.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { clientAccessToken } from "../modules/twin-iam-keycloak/index.ts";
import { compareMutation } from "../modules/twin-db-diff/index.ts";
import { compareApi } from "../modules/twin-browser-api/index.ts";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing local fixture setting: ${name}.`);
  return value;
};
/** Returns measure Clinical Writes. */
export async function measureClinicalWrites(config: {
  authorization: string; token: string; target: URL; postgres?: string;
}) {
const { authorization, token, target, postgres } = config;
const twins = {
  legacy: { base: new URL("http://127.0.0.1:18300/openmrs/ws/rest/v1/"), headers: { authorization } },
  target: { base: new URL("/ws/rest/v1/", target), headers: { authorization: `Bearer ${token}` } },
};
const birthdate = "1985-04-12";
const name = { givenName: "Synthetic", familyName: "TfParity" };
const idType = "05a29f94-c0ed-11e2-94be-8c13b969e334";
const location = "8d6c993e-c2cc-11de-8d13-0010c6dffd0f";
const encounterType = "67a71486-1a54-468f-ac3e-7091a9a79584";
const concept = { legacy: "5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", target: "00000000-0000-4000-8000-000000005089" };
const alpha = "0123456789ACDEFGHJKLMNPRTUVWXY";
const raw = String(randomInt(10_000_000, 99_999_999));
const sum = [...raw].reverse().reduce((acc, digit, index) => {
  const value = Number(digit) * (index % 2 === 0 ? 2 : 1);
  return acc + Math.floor(value / alpha.length) + value % alpha.length;
}, 0);
const identifier = raw + alpha[(alpha.length - sum % alpha.length) % alpha.length];
const person = { gender: "F", birthdate, names: [name] };
const identifiers = [{ identifier, identifierType: idType, location, preferred: true }];
const write = async (side: keyof typeof twins, route: string, body: unknown) => {
  const { base, headers } = twins[side];
  const response = await fetch(new URL(route, base), { method: "POST", headers: { ...headers, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(20_000) });
  console.log(side, route, response.status);
  if (response.status !== 201) throw new Error(`Fixture write failed: ${side}/${route} HTTP ${response.status}.`);
  return z.object({ uuid: z.uuid() }).parse(await response.json()).uuid;
};
const sql = (side: keyof typeof twins, query: string) => {
  const args = side === "legacy"
    ? ["exec", "tf4-openmrs-mysql", "sh", "-c", 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -N -u "$MYSQL_USER" "$MYSQL_DATABASE" -e "$1"', "snapshot", query]
    : ["exec", postgres ?? "tf4-postgres-1", "psql", "-U", postgres ? "postgres" : "tf4",
      "-d", postgres ? "postgres" : "tf4_openmrs_target", "-At", "-F", "\t", "-c", query];
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
};
if (!postgres) for (const query of [
  "INSERT INTO identifier_type VALUES ('05a29f94-c0ed-11e2-94be-8c13b969e334','OpenMRS ID','urn:tf4:openmrs-id') ON CONFLICT DO NOTHING",
  "INSERT INTO location VALUES ('8d6c993e-c2cc-11de-8d13-0010c6dffd0f','Unknown Location') ON CONFLICT DO NOTHING",
  "INSERT INTO encounter_type VALUES ('67a71486-1a54-468f-ac3e-7091a9a79584','Vitals') ON CONFLICT DO NOTHING",
  "INSERT INTO vital_concept VALUES ('00000000-0000-4000-8000-000000005089','Weight (kg)','kg',0,500) ON CONFLICT DO NOTHING",
]) sql("target", query);
const escId = /^[0-9]{8}[0-9A-Z]$/.test(identifier) ? identifier : (() => { throw new Error("Invalid fixture identifier."); })();
const readRows = (raw: string) => raw ? raw.split("\n").map(line => line.split("\t")) : [];
const ids = { legacy: "", target: "" };
const registration = await compareMutation({
  id: "registration-rows", keys: ["key"],
  snapshot: async side => readRows(sql(side, side === "legacy"
    ? `SELECT i.identifier,p.gender,p.birthdate,n.given_name,n.family_name,i.preferred FROM patient_identifier i JOIN person p ON p.person_id=i.patient_id JOIN person_name n ON n.person_id=p.person_id WHERE i.identifier='${escId}' AND i.voided=0`
    : postgres
      ? `SELECT i.identifier,p.gender,p.birthdate,n.given_name,n.family_name,CASE WHEN i.preferred THEN 1 ELSE 0 END FROM patient_identifier i JOIN patient p ON p.uuid=i.patient_uuid JOIN patient_name n ON n.patient_uuid=p.uuid AND n.preferred WHERE i.identifier='${escId}'`
      : `SELECT i.identifier,p.gender,p.birthdate,p.given_name,p.family_name,CASE WHEN i.preferred THEN 1 ELSE 0 END FROM patient_identifier i JOIN patient p ON p.uuid=i.patient_uuid WHERE i.identifier='${escId}'`))
    .map(row => {
      const [key, gender, date, given, family, preferred] = z.tuple([
        z.string(), z.string(), z.string(), z.string(), z.string(), z.string(),
      ]).parse(row);
      return { key, gender, date: date.slice(0, 10), given, family, preferred };
    }),
  mutate: async () => {
    const personId = await write("legacy", "person", person);
    ids.legacy = await write("legacy", "patient", { person: personId, identifiers });
    ids.target = await write("target", "patient", { person, identifiers });
  },
});
const search = await compareApi(twins, { id: "patient-search", method: "GET", path: `patient?q=${encodeURIComponent(identifier)}`,
  expectedStatus: 200, compare: (response, side) => {
    const { results } = z.object({ results: z.array(z.object({ uuid: z.uuid() })) }).parse(response);
    if (!results.some(item => item.uuid === ids[side])) throw new Error(`Missing created patient in ${side} search.`);
    return results.length;
  } });
const fhirPatient = z.object({ resourceType: z.literal("Patient"), id: z.uuid(), birthDate: z.string(), gender: z.string(),
  name: z.array(z.object({ given: z.array(z.string()), family: z.string() })),
  identifier: z.array(z.object({ value: z.string() })),
});
const fhir = await compareApi(twins, { id: "authenticated-fhir-patient", method: "GET", expectedStatus: 200,
  path: { legacy: `/openmrs/ws/fhir2/R4/Patient/${ids.legacy}`, target: `/ws/fhir2/R4/Patient/${ids.target}` },
  compare: (body, side) => {
    const patient = fhirPatient.parse(body);
    if (patient.id !== ids[side] || !patient.identifier.some(entry => entry.value === identifier) ||
        !patient.name.some(entry => entry.family === name.familyName && entry.given.includes(name.givenName)))
      throw new Error(`FHIR Patient on ${side} did not match the registered fixture.`);
    return { birthDate: patient.birthDate, gender: patient.gender, resourceType: patient.resourceType };
  },
});
const vitals = await compareMutation({
  id: "vitals-rows", keys: ["key"],
  snapshot: async side => readRows(sql(side, side === "legacy"
    ? `SELECT 'weight', t.uuid,l.uuid,o.value_numeric FROM patient_identifier i JOIN encounter e ON e.patient_id=i.patient_id JOIN encounter_type t ON t.encounter_type_id=e.encounter_type JOIN location l ON l.location_id=e.location_id JOIN obs o ON o.encounter_id=e.encounter_id JOIN concept c ON c.concept_id=o.concept_id WHERE i.identifier='${escId}' AND c.uuid='5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' AND e.voided=0 AND o.voided=0`
    : postgres
      ? `SELECT 'weight',e.encounter_type_uuid,e.location_uuid,o.value_numeric FROM patient_identifier i JOIN encounter e ON e.patient_uuid=i.patient_uuid JOIN obs o ON o.encounter_uuid=e.uuid WHERE i.identifier='${escId}' AND o.concept_uuid='00000000-0000-4000-8000-000000005089'`
      : `SELECT 'weight',e.type_uuid,e.location_uuid,o.value_numeric FROM patient_identifier i JOIN encounter e ON e.patient_uuid=i.patient_uuid JOIN obs o ON o.encounter_uuid=e.uuid WHERE i.identifier='${escId}' AND o.concept_uuid='00000000-0000-4000-8000-000000005089'`))
    .map(row => {
      const [key, type, location, value] = z.tuple([z.string(), z.uuid(), z.uuid(), z.coerce.number()]).parse(row);
      return { key, type, location, value };
    }),
  mutate: async () => {
    for (const side of ["legacy", "target"] as const) {
      await write(side, "encounter", { patient: ids[side], encounterType, location,
        ...(side === "target" && postgres ? { encounterDatetime: new Date().toISOString() } : {}),
        obs: [{ concept: concept[side], value: 70.5 }] });
    }
  },
});
return { registration, search, fhir, vitals };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const authorization = required("OPENMRS_LEGACY_CLINICIAN_AUTH");
  const token = await clientAccessToken(new URL(required("OPENMRS_OIDC_ISSUER")),
    required("OPENMRS_CLINICIAN_CLIENT"), required("OPENMRS_CLINICIAN_SECRET"));
  const result = await measureClinicalWrites({ authorization, token, target: new URL("http://127.0.0.1:18302") });
  console.log(JSON.stringify(result, null, 2));
  if (!result.search.passed || !result.fhir.passed ||
      [result.registration, result.vitals].some(check => !check.passed || check.legacy.added !== 1)) process.exitCode = 1;
}
