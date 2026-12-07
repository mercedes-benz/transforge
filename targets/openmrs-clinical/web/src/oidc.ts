// Implements oidc.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Describes config. */
export type Config = {
  issuer: string;
  clientId: string;
  publicOrigin: string;
  redirectUri: string;
  viewerRole: string;
  clinicianRole: string;
};

/** Describes session. */
export type Session = {
  accessToken: string;
  expiresAt: number;
  canRead: boolean;
  canWrite: boolean;
};

type Discovery = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  authorization_response_iss_parameter_supported?: boolean;
};

type Transaction = {
  state: string;
  verifier: string;
  startedAt: number;
  issuer: string;
  clientId: string;
  redirectUri: string;
};

const callbackPath = '/oidc/callback';
const transactionKey = 'clinical.pkce';
const transactionLifetime = 10 * 60 * 1000;

/** Returns take Callback. */
export function takeCallback(): URLSearchParams | null {
  if (window.location.pathname !== callbackPath) return null;
  const query = new URLSearchParams(window.location.search);
  window.history.replaceState(null, '', '/');
  return query;
}

/** Load Config. */
export async function loadConfig(): Promise<Config> {
  const response = await fetch('/api/config', {
    mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('Could not load sign-in configuration.');
  const config = await response.json() as Config;
  if (config.publicOrigin !== window.location.origin ||
      config.redirectUri !== `${window.location.origin}${callbackPath}` ||
      !config.clientId || !config.issuer) {
    throw new Error('Sign-in configuration does not match this site.');
  }
  return config;
}

function safeEndpoint(value: string): URL {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.hash) {
    throw new Error('The identity provider endpoint is not trusted.');
  }
  return url;
}

async function discover(config: Config): Promise<Discovery> {
  const issuer = safeEndpoint(config.issuer);
  if (issuer.search) throw new Error('The configured issuer URL is invalid.');
  const response = await fetch(`${config.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, {
    credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('Could not contact the identity provider.');
  const metadata = await response.json() as Discovery;
  if (metadata.issuer !== config.issuer) throw new Error('The identity provider issuer did not match.');
  return metadata;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Returns sign In. */
export async function signIn(config: Config): Promise<void> {
  const metadata = await discover(config);
  const authorize = safeEndpoint(metadata.authorization_endpoint);
  if (!window.crypto.subtle) throw new Error('Sign in requires a secure browser origin.');
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const transaction: Transaction = {
    state, verifier, startedAt: Date.now(), issuer: config.issuer,
    clientId: config.clientId, redirectUri: config.redirectUri,
  };
  for (const [name, value] of Object.entries({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
    scope: 'openid', state, code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: 'S256', prompt: 'login',
  })) authorize.searchParams.set(name, value);
  sessionStorage.setItem(transactionKey, JSON.stringify(transaction));
  window.location.assign(authorize.href);
}

/** Returns complete Sign In. */
export async function completeSignIn(config: Config, query: URLSearchParams): Promise<Session> {
  const saved = sessionStorage.getItem(transactionKey);
  sessionStorage.removeItem(transactionKey);
  const transaction = saved ? JSON.parse(saved) as Transaction : null;
  if (!transaction || query.getAll('state').length !== 1 || query.get('state') !== transaction.state ||
      Date.now() - transaction.startedAt > transactionLifetime || transaction.startedAt > Date.now() ||
      transaction.issuer !== config.issuer || transaction.clientId !== config.clientId ||
      transaction.redirectUri !== config.redirectUri) {
    throw new Error('The sign-in request was missing or expired. Please sign in again.');
  }
  if (query.has('error')) throw new Error('Sign-in was canceled or declined. Please try again.');
  const code = query.get('code');
  if (!code || query.getAll('code').length !== 1) throw new Error('The sign-in response did not include a valid code.');
  const metadata = await discover(config);
  const issuer = query.get('iss');
  if (query.getAll('iss').length > 1 ||
      ((query.has('iss') || metadata.authorization_response_iss_parameter_supported) && issuer !== config.issuer)) {
    throw new Error('The sign-in response issuer did not match.');
  }
  const response = await fetch(safeEndpoint(metadata.token_endpoint), {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: { Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: config.clientId,
      redirect_uri: config.redirectUri, code_verifier: transaction.verifier }),
  });
  if (!response.ok) throw new Error('Code exchange failed. Please sign in again.');
  const { access_token: accessToken, token_type: tokenType, expires_in: expiresIn } = await response.json();
  if (typeof accessToken !== 'string' || !accessToken || typeof tokenType !== 'string' ||
      tokenType.toLowerCase() !== 'bearer' || typeof expiresIn !== 'number' ||
      !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error('The identity provider returned an invalid access token response.');
  }
  return sessionFromToken(config, accessToken, expiresIn);
}

function sessionFromToken(config: Config, accessToken: string, expiresIn: number): Session {
  const encoded = accessToken.split('.')[1];
  if (!encoded) throw new Error('The API requires a JWT access token.');
  const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
  const claims = JSON.parse(new TextDecoder().decode(bytes)) as { exp?: number; realm_access?: { roles?: unknown } };
  const roles = claims.realm_access?.roles;
  const canWrite = Array.isArray(roles) && roles.includes(config.clinicianRole);
  const expiresAt = Math.min(Date.now() + expiresIn * 1000,
    typeof claims.exp === 'number' ? claims.exp * 1000 : Infinity);
  if (expiresAt <= Date.now()) throw new Error('The access token has expired. Please sign in again.');
  return { accessToken, expiresAt, canWrite,
    canRead: canWrite || (Array.isArray(roles) && roles.includes(config.viewerRole)) };
}
