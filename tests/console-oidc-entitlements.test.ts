// Exercises enterprise OIDC UserInfo authorization and subject binding.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { startConsole } from "../src/console/server.ts";
import { tempDir } from "./helpers.ts";

test("enterprise Console grants mapped UserInfo roles only for the signed-in subject", async context => {
  const issuer = "https://issuer.example.invalid/oidc";
  const client = "example-client", secret = "FAKE-KEY-FOR-TESTING";
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(publicKey), kid: "example", alg: "RS256" };
  const originalFetch = globalThis.fetch;
  let nonce = "", entitlement = "example-project-admin", userInfoSubject = "example-user", userInfoRequests = 0;
  context.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    if (!String(input).startsWith(issuer + "/")) return originalFetch(input, init);
    switch (String(input).slice(issuer.length)) {
      case "/.well-known/openid-configuration":
        return Response.json({ issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token",
          userinfo_endpoint: issuer + "/userinfo", jwks_uri: issuer + "/jwks", code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post"], id_token_signing_alg_values_supported: ["RS256"] });
      case "/token": {
        const body = new URLSearchParams(String(init?.body));
        assert.equal(body.get("client_id"), client);
        assert.equal(body.get("client_secret"), secret);
        assert.equal(body.get("redirect_uri"), "https://console.example.invalid/api/auth/callback");
        const idToken = await new SignJWT({ nonce }).setIssuer(issuer).setAudience(client).setSubject("example-user")
          .setIssuedAt().setExpirationTime("5m").setProtectedHeader({ alg: "RS256", kid: jwk.kid }).sign(privateKey);
        return Response.json({ token_type: "Bearer", access_token: "example-access-token", id_token: idToken });
      }
      case "/jwks":
        return Response.json({ keys: [jwk] });
      case "/userinfo":
        userInfoRequests++;
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer example-access-token");
        return Response.json({ sub: userInfoSubject, entitlement_group: [entitlement] });
      default:
        throw new Error("Unexpected OIDC request");
    }
  });
  const console = await startConsole({
    TF4_CONSOLE_OIDC_ISSUER: issuer, TF4_CONSOLE_OIDC_CLIENT_ID: client, TF4_CONSOLE_OIDC_CLIENT_SECRET: secret,
    TF4_CONSOLE_OIDC_REQUIRE_ENTITLEMENT: "true", TF4_CONSOLE_PUBLIC_URL: "https://console.example.invalid",
    TF4_CONSOLE_OIDC_ROLE_MAP: '{"approver":["example-project-admin"]}',
    TF4_CONSOLE_SESSION_SECRET: "FAKE-SESSION-KEY-FOR-TESTING-ONLY",
    TF4_RUNS_DIR: tempDir("console-oidc-entitlements"),
  }, 0);
  context.after(() => new Promise<void>(resolve => console.close(() => resolve())));
  if (!console.listening) await once(console, "listening");
  const address = console.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  async function signIn() {
    const login = await originalFetch(origin + "/api/auth/login", { redirect: "manual" });
    assert.equal(login.status, 303);
    const params = new URL(login.headers.get("location")!).searchParams;
    nonce = params.get("nonce")!;
    const cookie = login.headers.getSetCookie()[0];
    assert.ok(cookie);
    return originalFetch(origin + "/api/auth/callback?" + new URLSearchParams({ code: "example", state: params.get("state")! }), {
      redirect: "manual", headers: { cookie: cookie.split(";")[0]! },
    });
  }
  const allowed = await signIn();
  assert.equal(allowed.headers.get("location"), "/");
  const session = allowed.headers.getSetCookie().find(cookie => cookie.startsWith("tf4_console_session="));
  assert.ok(session);
  const current = await originalFetch(origin + "/api/session", { headers: { cookie: session.split(";")[0] } });
  assert.deepEqual(await current.json(), {
    mode: "oidc", user: { subject: "example-user", name: "example-user", role: "approver", mode: "oidc" },
    canApprove: true, canOperate: false, canLaunch: true,
  });

  entitlement = "unmapped";
  const unmapped = await signIn();
  assert.equal(unmapped.headers.get("location"), "/?signin=failed");
  assert.ok(!unmapped.headers.getSetCookie().some(cookie => cookie.startsWith("tf4_console_session=")));
  entitlement = "example-project-admin";
  userInfoSubject = "different-user";
  assert.equal((await signIn()).headers.get("location"), "/?signin=failed");
  assert.equal(userInfoRequests, 3);
});
