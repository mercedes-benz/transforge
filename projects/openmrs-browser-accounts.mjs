// Implements openmrs browser accounts.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { URL, URLSearchParams } from "node:url";
import { z } from "zod";

const { fetch, AbortSignal } = globalThis;
const legacy = "http://127.0.0.1:18300/openmrs/ws/rest/v1/";
const kc = "http://127.0.0.1:18301";
const realm = "tf4-clinical";
const ref = z.object({ uuid: z.uuid(), display: z.string() });
const referenceList = z.object({ results: z.array(ref) });
const id = z.object({ id: z.uuid() });

async function request(url, authorization, body, method = body === undefined ? "GET" : "POST", expected = [200, 201, 204]) {
  const response = await fetch(url, { method, redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { authorization, accept: "application/json", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  if (!expected.includes(response.status))
    throw new Error(`Fixture ${method} ${new URL(url).pathname} returned HTTP ${response.status}.`);
  return response.status === 204 || !response.headers.get("content-type")?.includes("json") ? null : response.json();
}

async function fixtureAdmins(legacyAdmin) {
  if (!legacyAdmin) throw new Error("Set OPENMRS_LEGACY_ADMIN_AUTH for the synthetic legacy fixture.");
  const legacyApi = (resource, body) => request(new URL(resource, legacy), legacyAdmin, body);
  const fromContainer = name => execFileSync("docker", ["exec", "tf4-openmrs-keycloak", "printenv", name], { encoding: "utf8" }).trim();
  const response = await fetch(`${kc}/realms/master/protocol/openid-connect/token`, { method: "POST", redirect: "error",
    signal: AbortSignal.timeout(15_000), body: new URLSearchParams({ client_id: "admin-cli", grant_type: "password",
      username: fromContainer("KC_BOOTSTRAP_ADMIN_USERNAME"), password: fromContainer("KC_BOOTSTRAP_ADMIN_PASSWORD") }) });
  if (!response.ok) throw new Error(`Keycloak fixture administration returned HTTP ${response.status}.`);
  const { access_token: token } = z.object({ access_token: z.string().min(1) }).parse(await response.json());
  const keycloak = (resource, body, method) => request(`${kc}/admin/realms/${realm}/${resource}`, `Bearer ${token}`, body, method);
  return { legacyApi, keycloak };
}

/** Create Matched Accounts. */
export async function createMatchedAccounts(legacyAdmin) {
  const { legacyApi, keycloak } = await fixtureAdmins(legacyAdmin);
  const roles = referenceList.parse(await legacyApi("role?limit=100")).results;
  const role = name => {
    const match = roles.find(entry => entry.display === name);
    if (!match) throw new Error(`Legacy fixture role unavailable: ${name}.`);
    return match.uuid;
  };
  const high = z.object({ privileges: z.array(ref) }).parse(await legacyApi(`role/${role("Privilege Level: High")}?v=full`));
  const findPatient = ref.parse(await legacyApi(`privilege/${encodeURIComponent("App: coreapps.findPatient")}`)).uuid;
  const createVisit = ref.parse(await legacyApi(`privilege/${encodeURIComponent("Task: coreapps.createVisit")}`)).uuid;
  const suffix = randomBytes(5).toString("hex");
  const accounts = {};
  for (const name of ["clinician", "viewer"]) {
    const username = `tf4-${name}-${suffix}`;
    const password = `Aa1!${randomBytes(24).toString("hex")}`;
    const mapped = name === "clinician"
      ? { privileges: [findPatient, createVisit], inheritedRoles: ["Application: Registers Patients", "Application: Enters Vitals",
        "Application: Uses Capture Vitals App", "Application: Uses Patient Summary"].map(role) }
      : { privileges: high.privileges.filter(entry => ["Get Patients", "Get Patient Identifiers", "Get People", "View Patients", "Get Concepts"].includes(entry.display)).map(entry => entry.uuid) };
    const legacyRole = ref.parse(await legacyApi("role", { name: username, description: "Synthetic twin parity role", ...mapped })).uuid;
    const person = ref.parse(await legacyApi("person", { gender: "U", names: [{ givenName: "Synthetic", familyName: "Parity" }] })).uuid;
    await legacyApi("user", { username, password, person, roles: [legacyRole] });
    if (name === "clinician") await legacyApi("provider", { person, identifier: username });
    await keycloak("users", { username, enabled: true, email: `${username}@example.invalid`, emailVerified: true,
      firstName: "Synthetic", lastName: "Parity", credentials: [{ type: "password", value: password, temporary: false }] });
    const [user] = z.tuple([id]).parse(await keycloak(`users?exact=true&username=${encodeURIComponent(username)}`));
    await keycloak(`users/${user.id}/role-mappings/realm`, [await keycloak(`roles/${name}`)]);
    accounts[name] = { username, password };
  }
  return accounts;
}

/** With Fixture User Tokens. */
export async function withFixtureUserTokens(legacyAdmin, accounts, checks) {
  const { keycloak, legacyApi } = await fixtureAdmins(legacyAdmin);
  const client = `tf4-matrix-${randomBytes(6).toString("hex")}`;
  const secret = randomBytes(28).toString("hex");
  await keycloak("clients", { clientId: client, secret, protocol: "openid-connect", enabled: true, publicClient: false,
    standardFlowEnabled: false, serviceAccountsEnabled: false, directAccessGrantsEnabled: true,
    protocolMappers: [
      { name: "api-audience", protocol: "openid-connect", protocolMapper: "oidc-audience-mapper",
        config: { "included.custom.audience": "clinical-api", "access.token.claim": "true" } },
      { name: "realm-roles", protocol: "openid-connect", protocolMapper: "oidc-usermodel-realm-role-mapper",
        config: { "claim.name": "roles", "jsonType.label": "String", multivalued: "true", "access.token.claim": "true" } },
    ],
  });
  const [created] = z.tuple([id]).parse(await keycloak(`clients?clientId=${client}`));
  try {
    const tokens = {};
    for (const [role, account] of Object.entries(accounts)) {
      const response = await fetch(`${kc}/realms/${realm}/protocol/openid-connect/token`, { method: "POST", redirect: "error",
        signal: AbortSignal.timeout(15_000), body: new URLSearchParams({ client_id: client, client_secret: secret,
          grant_type: "password", username: account.username, password: account.password }) });
      if (!response.ok) throw new Error(`Matched fixture authentication for ${role} returned HTTP ${response.status}.`);
      tokens[role] = z.object({ access_token: z.string().min(1) }).parse(await response.json()).access_token;
    }
    return await checks(tokens, legacyApi);
  } finally {
    await keycloak(`clients/${created.id}`, undefined, "DELETE");
  }
}
