<!-- Documents authentication for deployed Console instances. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Console authentication

Do not enable `AUTH_DEV_BYPASS` on a deployed [Console](console.md).

## Keycloak OIDC

Keep the operator console in a separate `tf4-console` realm and client. Enable
standard authorization-code flow, require S256 PKCE, and disable password
and implicit grants for the console client. Register the exact
`<console-origin>/api/auth/callback` redirect URI, or use the exact configured
callback path if you override the default.

Map the realm roles to a multivalued string `tf4_roles` claim in the ID token,
assigning the minimum role appropriate to each user. With the default role
configuration, an identity without a matching role has read-only viewer access.
If `TF4_CONSOLE_OIDC_REQUIRE_ENTITLEMENT=true`, sign-in instead requires a
role from the configured `TF4_CONSOLE_OIDC_ROLE_MAP`.

### Project workspace administration

`TF4_CONSOLE_OIDC_PROJECT_ADMIN_MAP` maps project slugs to allowed entitlement
values; for example, `{"example-project":["example-project-workspace-admin"]}`.
The Console matches exact entitlement values, case-insensitively, using the same
configured claim names as its OIDC role mapping. The authenticated project grant
is distinct from the Console-wide role and tied to the configured mapping.
Changing the mapping or claim names requires signing in again. A missing mapping,
development bypass, and gateway authentication do not grant this authority.

This configures the authorization layer only; it does not enable a workspace
editor or add workspace takeover routes.

Operators, approvers and administrators can create projects, start runs and
resume eligible runs. Only approvers and administrators can approve, retry
or promote eligible runs.

| Environment variable | Value |
| --- | --- |
| `TF4_CONSOLE_OIDC_ISSUER` | Local example: `http://127.0.0.1:18301/realms/tf4-console` |
| `TF4_CONSOLE_PUBLIC_URL` | Console origin, e.g. `http://127.0.0.1:18306` |
| `TF4_CONSOLE_OIDC_CLIENT_ID` | Client ID; defaults to `tf4-console` when entitlement mapping is not required |
| `TF4_CONSOLE_OIDC_CLIENT_SECRET` | Secret-manager value for a confidential client; omit for a public PKCE client |
| `TF4_CONSOLE_SESSION_SECRET` | High-entropy secret-manager value of at least 32 bytes |
| `TF4_CONSOLE_OIDC_CALLBACK_PATH` | Callback path; defaults to `/api/auth/callback` |

Non-loopback origins require HTTPS. Sign-out clears the console session,
not the upstream Keycloak SSO session.

## Trusted gateway

For gateway authentication instead of OIDC, the gateway must remove inbound
`X-TF4-User` and `X-TF4-Proxy-Token` before adding the authenticated identity
and a shared runtime secret (`TF4_CONSOLE_AUTH_PROXY_TOKEN`, at least 32
characters). Gateway identities default to viewer; `TF4_CONSOLE_PROXY_ROLE`
is a single server-side role for that trusted gateway deployment. Only users
authorized to view run evidence should be routed to the console.
