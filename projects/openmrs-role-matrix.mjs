// Implements openmrs role matrix.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Buffer } from "node:buffer";
import { randomInt } from "node:crypto";
import { URL } from "node:url";
import { z } from "zod";
import { withFixtureUserTokens } from "./openmrs-browser-accounts.mjs";

const { fetch, AbortSignal } = globalThis;
const patient = z.object({ uuid: z.uuid() });
const alpha = "0123456789ACDEFGHJKLMNPRTUVWXY";
function fixtureIdentifier() {
  const raw = String(randomInt(10_000_000, 99_999_999));
  const sum = [...raw].reverse().reduce((acc, digit, index) => {
    const value = Number(digit) * (index % 2 === 0 ? 2 : 1);
    return acc + Math.floor(value / alpha.length) + value % alpha.length;
  }, 0);
  return raw + alpha[(alpha.length - sum % alpha.length) % alpha.length];
}
const location = "8d6c993e-c2cc-11de-8d13-0010c6dffd0f";
const encounterType = "67a71486-1a54-468f-ac3e-7091a9a79584";
const identifierType = "05a29f94-c0ed-11e2-94be-8c13b969e334";
const sides = {
  legacy: { url: "http://127.0.0.1:18300/openmrs/ws/rest/v1/", concept: "5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
  target: { url: "http://127.0.0.1:18302/ws/rest/v1/", concept: "00000000-0000-4000-8000-000000005089" },
};

/** Defines measure Role Matrix. */
export const measureRoleMatrix = (legacyAdmin, accounts, targetOrigin) => withFixtureUserTokens(legacyAdmin, accounts, async (tokens, legacyApi) => {
  const matrix = [];
  for (const [side, { url, concept }] of Object.entries(sides)) {
    const base = side === "target" && targetOrigin ? new URL("/ws/rest/v1/", targetOrigin) : new URL(url);
    let clinicianPatient;
    let clinicianIdentifier;
    for (const role of ["clinician", "viewer"]) {
      const { username, password } = accounts[role];
      const authorization = side === "legacy" ? `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` : `Bearer ${tokens[role]}`;
      const person = { gender: "F", birthdate: "1985-04-12", names: [{ givenName: "Synthetic", familyName: "ParityMatrix" }] };
      const identifier = fixtureIdentifier();
      const request = (route, body) => fetch(new URL(route, base), { method: body ? "POST" : "GET", redirect: "error",
        signal: AbortSignal.timeout(15_000), headers: { authorization, accept: "application/json", "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined });
      const personForSide = side === "legacy" ? patient.parse(await legacyApi("person", person)).uuid : person;
      const registration = await request("patient", { person: personForSide,
        identifiers: [{ identifier, identifierType, location, preferred: true }] });
      if (role === "clinician" && registration.status === 201) {
        clinicianPatient = patient.parse(await registration.json()).uuid;
        clinicianIdentifier = identifier;
      }
      const search = await request(`patient?q=${encodeURIComponent(clinicianIdentifier ?? identifier)}`);
      const found = search.status === 200 && clinicianPatient
        ? z.object({ results: z.array(patient) }).parse(await search.json()).results.some(item => item.uuid === clinicianPatient)
        : false;
      const vitals = clinicianPatient && await request("encounter",
        { patient: clinicianPatient, encounterType, location,
          ...(side === "target" && targetOrigin ? { encounterDatetime: new Date().toISOString() } : {}),
          obs: [{ concept, value: 70.5 }] });
      const expectedWrite = role === "clinician" ? 201 : 403;
      matrix.push({ side, role, search: search.status, found, registration: registration.status, vitals: vitals ? vitals.status : null,
        passed: search.status === 200 && found && registration.status === expectedWrite && vitals?.status === expectedWrite });
    }
  }
  return { passed: matrix.every(entry => entry.passed), matrix };
});
