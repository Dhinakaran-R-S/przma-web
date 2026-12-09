/**
 * auth.ts
 * ────────
 * ROPC (username/password) login — relays through /api/keycloak-ropc (same
 * origin, server-side) straight to Keycloak's own token endpoint, rather
 * than the originally-intended "real and already live" backend this file
 * used to call (desktop app's auth_login target, api.przma.com): confirmed
 * by hand that backend currently returns 502 — its own nginx is up, but
 * whatever it's supposed to proxy to isn't. See keycloak-ropc/route.ts for
 * the full story of why this relay exists and why it's server-side.
 *
 * REPLACES THE REDIRECT-BASED keycloak-js FLOW (keycloak-auth.ts), reverted
 * back to this on request — that flow requires a secure context end-to-end
 * (this app's origin AND Keycloak's own origin both HTTPS), confirmed via
 * two real, different browser errors (Web Crypto API unavailable, then
 * Mixed Content blocking the token exchange) once Keycloak was decided to
 * stay on plain HTTP ("keep this as http://172.235.18.126:8180, we will
 * secure keycloak later"). ROPC has no such requirement — the password
 * goes to OUR OWN origin (this relay), which then talks to Keycloak
 * server-to-server, outside any browser security context entirely.
 *
 * TRADEOFF, STATED PLAINLY: this means the user's password does pass
 * through przma-web's own JS and server again, which the keycloak-js
 * redirect flow was specifically built to avoid. Keycloak's hosted login
 * page is no longer where the password is typed. This is a deliberate,
 * explicit choice, not an oversight — revisit if/when Keycloak gets HTTPS.
 */

export interface AuthSession {
  token: string;
  did: string;
  nickname: string;
  isVerified: boolean;
  tenantUuid?: string;
  storageTier?: 1 | 2 | 3;
}

interface KeycloakTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface KeycloakClaims {
  preferred_username?: string;
  sub?: string;
  realm_access?: { roles?: string[] };
  email_verified?: boolean;
}

function decodeJwtPayload(token: string): KeycloakClaims {
  const base64Url = token.split(".")[1] ?? "";
  const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
  const json = typeof window !== "undefined" ? atob(base64) : Buffer.from(base64, "base64").toString("utf8");
  return JSON.parse(json) as KeycloakClaims;
}

/** Same derivation as PRZMAWeb.Plugs.KeycloakAuth.extract_tier/1 and
 *  keycloak-auth.ts's extractStorageTier — three copies now exist (backend,
 *  redirect flow, this ROPC flow) because each lives in a different
 *  runtime that can't share a module; kept small and identical on purpose
 *  so drift is easy to spot and fix in all three at once if the roles ever
 *  change. */
function extractStorageTier(roles: string[]): 1 | 2 | 3 {
  if (roles.includes("tier3-user")) return 3;
  if (roles.includes("tier2-user")) return 2;
  return 1;
}

/** Logs in via Keycloak's real password grant, relayed through our own
 *  server (see keycloak-ropc/route.ts) so the request never has to leave
 *  a secure-context-safe path. */
export async function login(username: string, password: string): Promise<AuthSession> {
  const res = await fetch("/api/keycloak-ropc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });

  const data = (await res.json()) as KeycloakTokenResponse;

  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Login failed (HTTP ${res.status})`);
  }

  const claims = decodeJwtPayload(data.access_token);
  const preferredUsername = claims.preferred_username ?? username;
  const roles = claims.realm_access?.roles ?? [];

  return {
    token: data.access_token,
    did: `did:przma:${preferredUsername}`,
    nickname: preferredUsername,
    isVerified: Boolean(claims.email_verified),
    tenantUuid: claims.sub ?? "",
    storageTier: extractStorageTier(roles),
  };
}

/** No real server-side session to revoke here (ROPC via a public client
 *  gets no refresh token to invalidate, and there's no session cookie the
 *  way the redirect flow had) — logging out is just discarding the token
 *  client-side. Kept as an async function/same signature as before so
 *  callers don't need to change. */
export async function logout(_token: string): Promise<void> {
  // Intentionally a no-op beyond the caller clearing its own stored session.
}
