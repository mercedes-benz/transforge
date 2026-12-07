<!-- Documents web. -->
<!-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Clinical browser workspace

This React/TypeScript slice uses the Spring Boot backend’s OpenMRS REST routes for patient search, patient registration, and weight encounters. It does not import or seed patients. Search works for viewers and clinicians; registration and vitals require the clinician role. The server enforces both roles regardless of which controls the browser displays.

## Production build

In the assembled project, place `web/` alongside the prior `backend/` slice. Use Node.js 22.12 or newer on the 22.x line, npm, Java 21, and Maven. From the assembled project root:

```sh
(cd web && npm ci && npm run build)
(cd backend && mvn -Pproduction package)
```

The web build writes `web/dist/`. The existing Maven production profile packages that directory as Spring static resources. Deploy the packaged backend: it serves the SPA at `/`, serves its assets from `/assets/`, and forwards `GET /oidc/callback` to `index.html` without redirecting away from the authorization response. If deploying behind a proxy, forward these paths, `/api/config`, and `/ws/rest/v1/**` to the same backend origin.

## Runtime setup

- Set `PUBLIC_ORIGIN` to the browser-facing HTTPS origin without a trailing slash. The browser obtains runtime identity configuration from `/api/config`; no build-time credentials or runtime secrets belong in the SPA.
- Configure a public OIDC client with Authorization Code flow, S256 PKCE, the exact redirect URI `${PUBLIC_ORIGIN}/oidc/callback`, and browser access from `PUBLIC_ORIGIN` to the provider’s discovery and token endpoints. Register the configured `OIDC_CLIENT_ID` and emit `API_AUDIENCE` and the configured `VIEWER_REALM_ROLE` or `CLINICIAN_REALM_ROLE` in the JWT access token (roles in `realm_access.roles`).
- Provision real backend reference data before use: identifier types, locations, encounter types, and a weight concept named `Weight` or `Body weight` (optionally followed by a parenthesized unit). The UI shows the concept’s configured unit and sends the entered value without converting it.
- Only the short-lived PKCE transaction (including the verifier and state) goes in tab session storage and is removed when the response is handled. Access tokens are held in memory; the app does not store or use ID or refresh tokens. Reloading or signing out clears the local session. Local sign-out does not revoke the access token or end the identity provider’s session; the next sign-in requests fresh authentication.
- Keep callback and search query strings, request bodies, and bearer headers out of proxy and application access logs. Serve clinical responses without intermediary caching.
