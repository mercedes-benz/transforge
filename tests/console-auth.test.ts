// Tests console auth.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { SignJWT } from "jose";
import { consoleAuth, mappedOidcRole } from "../src/console/auth.ts";
import { startConsole } from "../src/console/server.ts";
import { tempDir } from "./helpers.ts";

test("enterprise OIDC denies unmapped claims and chooses the highest explicitly mapped entitlement", () => {
  const mapping = { admin: ["example-super-admin"], approver: ["example-project-admin"], operator: ["example-project-user"] };
  assert.equal(mappedOidcRole({ groups: ["EXAMPLE-project-user"], roles: "example-project-admin" }, ["groups", "roles"], mapping), "approver");
  assert.equal(mappedOidcRole({ authorization_group: ["example-super-admin"] }, ["authorization_group"], mapping), "admin");
  assert.equal(mappedOidcRole({ groups: ["unrelated"], tf4_roles: ["admin"] }, ["groups"], mapping), undefined);
  assert.throws(() => consoleAuth({
    AUTH_DEV_BYPASS: "true",
    TF4_CONSOLE_OIDC_REQUIRE_ENTITLEMENT: "true",
  }), /Invalid enterprise OIDC/);
});

test("console requests require a signed session and enforce approval and operator roles", async context => {
  const secret = "FAKE-KEY-FOR-TESTING-ONLY-NOT-FOR-USE";
  const runs = tempDir("console-auth");
  context.after(() => rm(runs, { recursive: true, force: true }));
  await mkdir(path.join(runs, "test-123"));
  const server = await startConsole({
    TF4_CONSOLE_OIDC_ISSUER: "http://127.0.0.1:18301/realms/tf4-console",
    TF4_CONSOLE_PUBLIC_URL: "http://127.0.0.1:18306",
    TF4_CONSOLE_SESSION_SECRET: secret,
    TF4_RUNS_DIR: runs,
  }, 0);
  context.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  assert.equal(address.address, "127.0.0.1");
  const origin = `http://127.0.0.1:${address.port}`;
  const home = await fetch(origin);
  assert.match(home.headers.get("Content-Security-Policy") ?? "", /(?:^|; )img-src 'self' data:;/);
  const session = async (role: string) => new SignJWT({ kind: "session",
    data: { subject: "fake-user", name: "Test user", mode: "oidc", role } })
    .setProtectedHeader({ alg: "HS256" }).setAudience("tf4-console").setExpirationTime("1m")
    .sign(new TextEncoder().encode(secret));
  const request = async (url: string, token?: string, payload = "{}") => fetch(origin + url, {
    method: "POST",
    headers: { "X-TF4-Console": "1", "Content-Type": "application/json", ...(token ? { Cookie: `tf4_console_session=${token}` } : {}) },
    body: payload,
  });
  const approve = "/api/runs/test-123/approve";
  const viewer = await session("viewer");
  assert.equal((await request(approve)).status, 401);
  assert.equal((await request(approve, `${viewer}a`)).status, 401);
  assert.equal((await request(approve, viewer)).status, 403);
  assert.equal((await request(approve, await session("operator"))).status, 403);
  assert.equal((await request(approve, await session("approver"))).status, 400, "approver reaches approval body validation");
  const operator = await session("operator"), approver = await session("approver");
  for (const action of ["retry", "promote", "resume"]) {
    const url = `/api/runs/test-123/${action}`;
    assert.equal((await request(url)).status, 401);
    assert.equal((await request(url, viewer)).status, 403);
    assert.equal((await request(url, operator, "[]")).status, action === "resume" ? 400 : 403);
    assert.equal((await request(url, approver, "[]")).status, 400);
  }
  assert.equal((await request("/api/runs", viewer)).status, 403);
  assert.equal((await request("/api/runs", await session("operator"))).status, 400, "operator reaches start validation");
  const projects = "/api/projects";
  assert.equal((await request(projects)).status, 401);
  assert.equal((await request(projects, viewer)).status, 403);
  assert.equal((await request(projects, operator)).status, 400, "operator reaches project validation");
  const decisions = "/api/projects/demo/legacy-decisions";
  assert.equal((await request(decisions, operator)).status, 403);
  assert.equal((await request(decisions, approver)).status, 400, "approver reaches decisions validation");
  const mutation = "/api/runs/test-123/mutation-approval";
  assert.equal((await request(mutation, operator)).status, 403);
  const invalidMutation = await request(mutation, approver);
  assert.equal(invalidMutation.status, 400);
  assert.deepEqual(await invalidMutation.json(), { error: "Invalid mutation approval." });
  const revision = "/api/runs/test-123/nfr-contract-revision";
  const withoutDelegation = await request(revision, approver);
  assert.equal(withoutDelegation.status, 403);
  assert.deepEqual(await withoutDelegation.json(), { error: "An approver and a run-scoped delegation are required." });
});

test("console can bind all interfaces with authentication but not with development bypass", async context => {
  const env = {
    TF4_CONSOLE_HOST: "0.0.0.0",
    TF4_RUNS_DIR: tempDir("console-bind"),
    TF4_CONSOLE_AUTH_PROXY_TOKEN: "FAKE-KEY-FOR-TESTING-ONLY-NOT-FOR-USE",
  };
  await assert.rejects(startConsole({ ...env, AUTH_DEV_BYPASS: "true" }, 0), /requires a loopback host/);
  const server = await startConsole(env, 0);
  context.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  assert.equal(address.address, "0.0.0.0");
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/runs`)).status, 401);
});

test("OIDC backchannel uses internal TLS while redirecting to the canonical issuer", async context => {
  const issuer = "https://192.0.2.10/auth/realms/tf4-console";
  const internal = "https://keycloak.example.invalid:8443";
  const fetchLocal = globalThis.fetch;
  const discoveryRequests: string[] = [];
  context.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith(internal)) return fetchLocal(input, init);
    discoveryRequests.push(input);
    return Promise.resolve(Response.json({ issuer,
      authorization_endpoint: issuer + "/protocol/openid-connect/auth",
      token_endpoint: issuer + "/protocol/openid-connect/token",
      jwks_uri: issuer + "/protocol/openid-connect/certs",
      code_challenge_methods_supported: ["S256"],
    }));
  });
  const env = {
    TF4_CONSOLE_OIDC_ISSUER: issuer,
    TF4_CONSOLE_OIDC_BACKCHANNEL: internal,
    TF4_CONSOLE_PUBLIC_URL: "https://192.0.2.10",
    TF4_CONSOLE_SESSION_SECRET: "FAKE-KEY-FOR-TESTING-ONLY-NOT-FOR-USE",
    TF4_RUNS_DIR: tempDir("console-backchannel"),
  };
  const server = await startConsole(env, 0);
  context.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const session = await fetchLocal(`http://127.0.0.1:${address.port}/api/session`);
  assert.deepEqual(await session.json(), {
    mode: "oidc", signInLabel: "Sign in with SSO", canApprove: false, canOperate: false, canLaunch: false,
  });
  const response = await fetchLocal(`http://127.0.0.1:${address.port}/auth/login`, { redirect: "manual" });
  assert.equal(response.status, 303);
  assert.deepEqual(discoveryRequests, [internal + "/auth/realms/tf4-console/.well-known/openid-configuration"]);
  const redirect = new URL(response.headers.get("Location")!);
  assert.equal(redirect.origin, "https://192.0.2.10");
  assert.equal(redirect.searchParams.get("redirect_uri"), "https://192.0.2.10/api/auth/callback");
  const custom = await startConsole({ ...env, TF4_CONSOLE_OIDC_CALLBACK_PATH: "/signin/return",
    TF4_CONSOLE_OIDC_PROVIDER_LABEL: " Sign in with Example SSO " }, 0);
  context.after(() => new Promise<void>(resolve => custom.close(() => resolve())));
  if (!custom.listening) await once(custom, "listening");
  const customAddress = custom.address();
  assert.ok(customAddress && typeof customAddress === "object");
  const origin = `http://127.0.0.1:${customAddress.port}`;
  assert.deepEqual(await (await fetchLocal(origin + "/api/session")).json(), {
    mode: "oidc", signInLabel: "Sign in with Example SSO", canApprove: false, canOperate: false, canLaunch: false,
  });
  const customLogin = await fetchLocal(origin + "/api/auth/login", { redirect: "manual" });
  assert.equal(new URL(customLogin.headers.get("Location")!).searchParams.get("redirect_uri"), "https://192.0.2.10/signin/return");
  assert.equal((await fetchLocal(origin + "/signin/return", { redirect: "manual" })).status, 303);
  assert.equal((await fetchLocal(origin + "/api/auth/callback", { redirect: "manual" })).status, 401);
  await assert.rejects(startConsole({ ...env, TF4_CONSOLE_OIDC_CALLBACK_PATH: "//other.example/callback" }, 0));
});
