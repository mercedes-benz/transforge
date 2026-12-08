// Implements auth.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jwtVerify, SignJWT } from "jose";
import * as oidc from "openid-client";
import { z } from "zod";
import { oidcEntitlements, projectAdminAuthorization, projectAdminGrant } from "./project-admin-auth.ts";

const role = z.enum(["viewer", "operator", "approver", "admin"]);
const identity = z.object({ subject: z.string().min(1).max(128), name: z.string().min(1).max(128),
  role, mode: z.enum(["oidc", "local", "gateway"]) });
const sessionIdentity = identity.extend({ projectAdmin: projectAdminGrant.optional() });
/** Authenticated identity used by Console routes. */
export type Identity = z.infer<typeof identity>;
const gatewayUser = z.string().regex(/^[a-zA-Z0-9._@-]{1,128}$/);
const flow = z.object({ verifier: z.string(), state: z.string(), nonce: z.string(), next: z.string() });
const sessionCookie = "tf4_console_session";
const flowCookie = "tf4_console_login";
const audience = "tf4-console";
const claimName = z.string().regex(/^[a-zA-Z0-9_.:-]{1,100}$/);
const callbackPath = z.string().max(256).regex(/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$/);
const roleMap = z.partialRecord(role, z.array(z.string().min(1)));
const orderedRoles = ["admin", "approver", "operator", "viewer"] as const;

/** Selects the highest Console role explicitly mapped to an IdP entitlement. */
export function mappedOidcRole(claims: Record<string, unknown>, names: string[], mapping: z.infer<typeof roleMap>) {
  const entitlements = oidcEntitlements(claims, names);
  return orderedRoles.find(value => mapping[value]?.some(item => entitlements.has(item.toUpperCase())));
}

/** Returns actor. */
export function actor(headers: IncomingMessage["headers"], bypass: boolean, proxyToken: string | undefined) {
  if (bypass) return "console-dev";
  const supplied = headers["x-tf4-proxy-token"];
  const user = gatewayUser.safeParse(headers["x-tf4-user"]);
  if (!proxyToken || typeof supplied !== "string" || !user.success) return;
  const left = Buffer.from(supplied), right = Buffer.from(proxyToken);
  if (left.length === right.length && timingSafeEqual(left, right)) return user.data;
}

/** Returns can Act. */
export function canAct(user: Pick<Identity, "role">, action: "approve" | "operate" | "launch") {
  return user.role === "admin" || (action === "launch" ? user.role === "operator" || user.role === "approver" :
    user.role === (action === "approve" ? "approver" : "operator"));
}

const loopback = (url: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
const readCookie = (req: IncomingMessage, name: string) => req.headers.cookie?.split(";")
  .map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
const nextUrl = (value: string | null, base: URL) => {
  const next = new URL(value?.startsWith("/") ? value : "/", base);
  return next.origin === base.origin && next.pathname === "/" ? next.pathname + next.search : "/";
};
const redirect = (res: ServerResponse, location: string) => res.writeHead(303, { Location: location }).end();

/** Returns console Auth. */
export function consoleAuth(env: NodeJS.ProcessEnv) {
  const bypass = env.AUTH_DEV_BYPASS === "true";
  const devRole = role.parse(env.TF4_CONSOLE_DEV_ROLE ?? "admin");
  const gatewayToken = env.TF4_CONSOLE_AUTH_PROXY_TOKEN;
  const gatewayRole = role.parse(env.TF4_CONSOLE_PROXY_ROLE ?? "viewer");
  const issuer = !bypass && env.TF4_CONSOLE_OIDC_ISSUER ? new URL(env.TF4_CONSOLE_OIDC_ISSUER) : undefined;
  const base = issuer ? new URL(z.string().parse(env.TF4_CONSOLE_PUBLIC_URL)) : undefined;
  const clientId = env.TF4_CONSOLE_OIDC_CLIENT_ID ?? audience;
  const clientSecret = env.TF4_CONSOLE_OIDC_CLIENT_SECRET;
  const requireEntitlement = env.TF4_CONSOLE_OIDC_REQUIRE_ENTITLEMENT === "true";
  const callback = base && new URL(callbackPath.parse(env.TF4_CONSOLE_OIDC_CALLBACK_PATH ?? "/api/auth/callback"), base);
  const scopes = [...new Set(["openid", ...(env.TF4_CONSOLE_OIDC_SCOPES || (requireEntitlement ? "profile email" : "profile"))
    .split(/\s+/).filter(value => claimName.safeParse(value).success)])];
  const roleClaims = [...new Set([...(env.TF4_CONSOLE_OIDC_ROLE_CLAIMS ?? "").split(",").map(value => value.trim())
    .filter(value => claimName.safeParse(value).success),
    "roles", "groups", "authorization_group", "entitlement_group"])];
  const mapping = requireEntitlement ? roleMap.parse(JSON.parse(env.TF4_CONSOLE_OIDC_ROLE_MAP ?? "{}")) : undefined;
  const projectAdmins = projectAdminAuthorization(env.TF4_CONSOLE_OIDC_PROJECT_ADMIN_MAP, roleClaims);
  if (projectAdmins.enabled && !issuer) throw new Error("Workspace project-admin mappings require OIDC authentication.");
  if (requireEntitlement && (bypass || !issuer || !clientSecret || !env.TF4_CONSOLE_OIDC_CLIENT_ID ||
    !Object.values(mapping ?? {}).some(entries => entries.length > 0)))
    throw new Error("Invalid enterprise OIDC entitlement configuration.");
  const backchannel = issuer && env.TF4_CONSOLE_OIDC_BACKCHANNEL ? new URL(env.TF4_CONSOLE_OIDC_BACKCHANNEL) : undefined;
  const secret = new TextEncoder().encode(env.TF4_CONSOLE_SESSION_SECRET ?? "");
  if (issuer && (!base || secret.length < 32 || base.origin !== base.href.slice(0, -1) ||
    [issuer, base].some(url => url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback(url))))))
    throw new Error("Invalid console OIDC configuration.");
  if (backchannel && (issuer?.protocol !== "https:" || backchannel.protocol !== "https:" ||
    backchannel.href !== `${backchannel.origin}/`))
    throw new Error("Invalid console OIDC backchannel origin.");
  if (!bypass && !issuer && (!gatewayToken || gatewayToken.length < 32))
    throw new Error("Configure console OIDC, proxy authentication or explicit development bypass.");
  const mode = bypass ? "local" : issuer ? "oidc" : "gateway";
  let config: Promise<oidc.Configuration> | undefined;
  const connection = () => config ??= oidc.discovery(issuer!, clientId, clientSecret,
    clientSecret ? (requireEntitlement ? oidc.ClientSecretPost(clientSecret) : oidc.ClientSecretBasic(clientSecret)) : oidc.None(), {
      execute: [...(issuer!.protocol === "http:" ? [oidc.allowInsecureRequests] : []), oidc.enableNonRepudiationChecks],
      ...(backchannel && { [oidc.customFetch]: (resource, options) => {
        const requested = new URL(resource);
        if (requested.origin !== issuer!.origin || requested.username || requested.password ||
          !requested.pathname.startsWith(issuer!.pathname + "/"))
          throw new Error("Unexpected OIDC backchannel endpoint.");
        return fetch(backchannel.origin + requested.pathname + requested.search, options);
      } }),
    }).catch(error => { config = undefined; throw error; });
  const cookie = (name: string, value: string, lifetime: number) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${lifetime}${base?.protocol === "https:" ? "; Secure" : ""}`;
  const sign = (kind: string, data: Record<string, unknown>, lifetime: number) => new SignJWT({ kind, data })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setAudience(audience).setExpirationTime(`${lifetime}s`).sign(secret);
  async function read<T>(req: IncomingMessage, name: string, kind: string, schema: z.ZodType<T>) {
    const token = readCookie(req, name);
    if (token) try {
      const { payload } = await jwtVerify(token, secret, { algorithms: ["HS256"], audience });
      if (payload.kind === kind) return schema.parse(payload.data);
    } catch { return; }
  }
  const authenticate = async (req: IncomingMessage): Promise<Identity | undefined> => {
    if (mode === "local") return { subject: "console-dev", name: "Local operator", role: devRole, mode };
    if (mode === "oidc") return read(req, sessionCookie, "session", identity);
    const user = actor(req.headers, false, gatewayToken);
    if (user) return { subject: user, name: user, role: gatewayRole, mode };
  };
  const authenticateProjectAdmin = async (req: IncomingMessage, project: string): Promise<Identity | undefined> => {
    if (mode !== "oidc" || !projectAdmins.enabled) return;
    const session = await read(req, sessionCookie, "session", sessionIdentity);
    if (session?.mode === "oidc" && projectAdmins.allows(project, session.projectAdmin)) return identity.parse(session);
  };
  async function route(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (mode !== "oidc" || !base || !callback) return false;
    if ((url.pathname === "/auth/login" || url.pathname === "/api/auth/login") && req.method === "GET") {
      const cfg = await connection();
      const verifier = oidc.randomPKCECodeVerifier(), state = oidc.randomState(), nonce = oidc.randomNonce();
      const login = oidc.buildAuthorizationUrl(cfg, { redirect_uri: callback.href, scope: scopes.join(" "),
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256", state, nonce });
      res.setHeader("Set-Cookie", cookie(flowCookie, await sign("login", { verifier, state, nonce, next: nextUrl(url.searchParams.get("next"), base) }, 300), 300));
      redirect(res, login.href);
      return true;
    }
    if (url.pathname === callback.pathname && req.method === "GET") {
      res.setHeader("Set-Cookie", cookie(flowCookie, "", 0));
      try {
        const pending = await read(req, flowCookie, "login", flow);
        if (!pending) throw new Error("No pending sign-in");
        const current = new URL(callback);
        current.search = url.search;
        const cfg = await connection();
        const tokens = await oidc.authorizationCodeGrant(cfg, current, {
          pkceCodeVerifier: pending.verifier, expectedState: pending.state, expectedNonce: pending.nonce, idTokenExpected: true,
        });
        const claims = tokens.claims();
        const roles = z.array(z.string()).catch([]).parse(claims?.tf4_roles);
        let granted = orderedRoles.find(value => roles.includes(value)) ?? "viewer";
        let entitlementClaims = { ...claims };
        if (mapping || projectAdmins.enabled) {
          if (!claims?.sub) throw new Error("Missing OIDC subject");
          const userInfo = tokens.access_token && cfg.serverMetadata().userinfo_endpoint
            ? await oidc.fetchUserInfo(cfg, tokens.access_token, claims.sub).catch(() => undefined) : undefined;
          entitlementClaims = { ...claims, ...userInfo };
        }
        if (mapping) {
          const entitlement = mappedOidcRole(entitlementClaims, roleClaims, mapping);
          if (!entitlement) throw new Error("No mapped OIDC entitlement");
          granted = entitlement;
        }
        const user = sessionIdentity.parse({ subject: claims?.sub, name: claims?.preferred_username ?? claims?.sub,
          role: granted, mode, projectAdmin: projectAdmins.grant(entitlementClaims) });
        const duration = Math.min(3600, (claims?.exp ?? 0) - Math.floor(Date.now() / 1000));
        if (duration <= 0) throw new Error("Expired identity");
        res.setHeader("Set-Cookie", [cookie(flowCookie, "", 0), cookie(sessionCookie, await sign("session", user, duration), duration)]);
        redirect(res, pending.next);
      } catch { redirect(res, "/?signin=failed"); }
      return true;
    }
    if (url.pathname === "/auth/logout" && req.method === "POST" && req.headers["x-tf4-console"] === "1") {
      res.setHeader("Set-Cookie", [cookie(sessionCookie, "", 0), cookie(flowCookie, "", 0)]);
      res.writeHead(204).end();
      return true;
    }
    return false;
  }
  return { authenticate, authenticateProjectAdmin, mode, route };
}
