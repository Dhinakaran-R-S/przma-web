/**
 * keycloak-auth.ts
 * ──────────────────
 * Real keycloak-js integration — replaces the ROPC (direct password POST)
 * flow in auth.ts with the redirect-based Authorization Code + PKCE flow.
 *
 * WHY THIS EXISTS: auth.ts's `login()` posts the raw username/password to
 * `/api/v1/oauth/token` from przma-web's own JS. The backend's
 * `PRZMAWeb.Plugs.KeycloakAuth` (confirmed by reading the real file on the
 * server) already validates genuine Keycloak-issued JWTs — it does local
 * JWKS verification, doesn't care how the browser obtained the token. So
 * switching HOW the token is obtained needs zero backend changes; only the
 * password ever touching przma-web's JS changes. With this flow, it
 * doesn't — the user types it on Keycloak's own hosted login page.
 *
 * CLAIM SHAPE — copied exactly from the real plug, not guessed:
 *   did          = "did:przma:" + token.preferred_username
 *   tenant_uuid  = token.sub
 *   storage_tier = 3 if "tier3-user" in realm_access.roles, else 2, else 1
 * If any of this drifts from the real plug later, `deriveSession` below is
 * the one place to fix — every caller goes through it.
 *
 * REAL CONFIG, CONFIRMED against the server (przma_backend's README):
 *   url:   https://auth.przma.com — Keycloak's "Frontend URL" setting was
 *          changed to this (confirmed: its own /.well-known/openid-
 *          configuration now reports issuer: https://auth.przma.com/realms/przma),
 *          so the earlier blockers for this flow are gone: no more Web
 *          Crypto API restriction (both this app's origin AND Keycloak's
 *          are real HTTPS now) and no more issuer mismatch / mixed-content
 *          block on the token-exchange iframe. This flow was reverted to
 *          auth.ts's ROPC for a while specifically because Keycloak was
 *          staying on plain HTTP — that's no longer true, so this (the
 *          more secure flow — password typed only on Keycloak's own
 *          hosted page, never in this app's JS) is back in use.
 *   realm: przma
 * clientId is NOT yet real — it must be a NEW PUBLIC client (no secret,
 * PKCE) created in Keycloak's admin console. The confidential client found
 * on the server (`przma-app`) is what Phoenix uses server-side for the
 * ROPC relay; a browser can't hold that client's secret and must not use
 * it. Until the public client exists, NEXT_PUBLIC_KEYCLOAK_CLIENT_ID is a
 * placeholder — everything below is real and ready, just not reachable
 * until that one value is real.
 */

import Keycloak from "keycloak-js";
import type { AuthSession } from "./auth";
import { appSignIn } from "./auth-mode";
import { freshSession, restoreSession, signOut } from "./app-auth";

const KEYCLOAK_URL = process.env.NEXT_PUBLIC_KEYCLOAK_URL || "https://auth.przma.com";
const KEYCLOAK_REALM = process.env.NEXT_PUBLIC_KEYCLOAK_REALM || "przma";
const KEYCLOAK_CLIENT_ID = process.env.NEXT_PUBLIC_KEYCLOAK_CLIENT_ID || "przma-web";

let instance: Keycloak | null = null;

/** One Keycloak client instance per page load — keycloak-js itself is not
 *  meant to be re-constructed per call. */
function getKeycloak(): Keycloak {
  if (!instance) {
    instance = new Keycloak({
      url: KEYCLOAK_URL,
      realm: KEYCLOAK_REALM,
      clientId: KEYCLOAK_CLIENT_ID,
    });
  }
  return instance;
}

/** Same derivation as PRZMAWeb.Plugs.KeycloakAuth.extract_tier/1 — kept as
 *  its own function so the one place this can drift from the backend is
 *  obvious and easy to fix. */
function extractStorageTier(roles: string[]): 1 | 2 | 3 {
  if (roles.includes("tier3-user")) return 3;
  if (roles.includes("tier2-user")) return 2;
  return 1;
}

function deriveSession(kc: Keycloak): AuthSession | null {
  if (!kc.authenticated || !kc.tokenParsed || !kc.token) return null;
  const claims = kc.tokenParsed as {
    preferred_username?: string;
    sub?: string;
    realm_access?: { roles?: string[] };
    email_verified?: boolean;
  };
  const preferredUsername = claims.preferred_username ?? "unknown";
  const roles = claims.realm_access?.roles ?? [];
  return {
    did: `did:przma:${preferredUsername}`,
    nickname: preferredUsername,
    token: kc.token,
    isVerified: Boolean(claims.email_verified),
    tenantUuid: claims.sub ?? "",
    storageTier: extractStorageTier(roles),
  };
}

/**
 * Initializes keycloak-js. Call once, on app boot. Returns the session if
 * one already exists, or null if not — null means "show the login button,"
 * not "something failed."
 *
 * NO onLoad: "check-sso" / silentCheckSsoRedirectUri here anymore —
 * removed after hitting "Restart login cookie not found" on real login
 * attempts, reproducible only in a real browser (a direct curl simulation
 * of the explicit login flow — same cookies, same form POST — worked
 * perfectly, isolating the problem to something the curl test didn't
 * exercise: this automatic silent-SSO check, which loads a hidden iframe
 * from auth.przma.com on every page load BEFORE the user clicks anything.
 * That's a third-party-cookie context, which modern browsers increasingly
 * restrict by default (including in incognito, where it still failed) —
 * a well-documented source of exactly this Keycloak error when the silent
 * check's session state conflicts with the real, explicit login that
 * follows. kc.init() without `onLoad` still correctly processes a genuine
 * return-from-login redirect (the code/state in the URL) regardless of
 * this setting — only the automatic "probe for an existing session on a
 * cold load" behavior is what's removed. Tradeoff: a user with an
 * existing Keycloak SSO session elsewhere won't be silently signed in
 * here anymore; they click "Sign in" once per browser session instead.
 */
export async function initKeycloak(): Promise<AuthSession | null> {
  if (appSignIn()) return restoreSession();
  const kc = getKeycloak();
  const authenticated = await kc.init({ pkceMethod: "S256" });
  return authenticated ? deriveSession(kc) : null;
}

/** Redirects the browser to Keycloak's own hosted login page. The password
 *  is typed there, on Keycloak's origin — never inside przma-web's JS. */
export function loginWithKeycloak(redirectUri?: string): void {
  void getKeycloak().login({ redirectUri: redirectUri ?? window.location.origin });
}

/** Redirects to Keycloak's logout endpoint, which clears Keycloak's own SSO
 *  session too — not just this app's local session. */
export function logoutWithKeycloak(redirectUri?: string): void {
  if (appSignIn()) {
    // Back to our own sign-in screen, with nothing of the old session left in memory.
    void signOut().finally(() => window.location.assign(redirectUri ?? "/"));
    return;
  }
  void getKeycloak().logout({ redirectUri: redirectUri ?? window.location.origin });
}

/**
 * Refreshes the token if it's within `minValiditySeconds` of expiring.
 * Call this before any API request that needs a fresh token on a
 * long-lived page, or on a timer — keycloak-js does not refresh on its
 * own without being asked.
 */
export async function ensureFreshToken(minValiditySeconds = 30): Promise<AuthSession | null> {
  if (appSignIn()) return freshSession(minValiditySeconds);
  const kc = getKeycloak();
  if (!kc.authenticated) return null;
  try {
    await kc.updateToken(minValiditySeconds);
  } catch {
    // Refresh token itself expired — the session is genuinely over.
    return null;
  }
  return deriveSession(kc);
}

export function getCurrentSession(): AuthSession | null {
  if (!instance) return null;
  return deriveSession(instance);
}
