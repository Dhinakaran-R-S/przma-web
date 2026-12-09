/**
 * Same-origin relay for Keycloak's own password-grant (ROPC) token endpoint.
 *
 * WHY THIS EXISTS: the originally-intended ROPC backend (auth.ts's old
 * `/api/proxy/api/v1/oauth/token` target, documented as "real and already
 * live" at api.przma.com) returns a 502 right now — confirmed by hand,
 * nginx there is up but whatever it proxies to isn't. Neither backend this
 * project actually runs (przma_backend, przma-monorepo's przma-backend) has
 * this endpoint at all (grepped both, zero matches). Keycloak itself DOES
 * always have this endpoint, standard OAuth2 — so this relays straight to
 * Keycloak instead of depending on any of those.
 *
 * WHY A SERVER-SIDE RELAY, NOT A DIRECT BROWSER FETCH: Keycloak stays on
 * plain HTTP (explicit decision — "keep this as http://172.235.18.126:8180,
 * we will secure keycloak later"), and this app's own origin is HTTPS. A
 * browser fetch from an HTTPS page straight to an HTTP endpoint is blocked
 * as mixed content — confirmed hitting exactly this with the redirect-based
 * login flow's token exchange. A server-to-server call made from HERE
 * (Next.js's Node runtime) isn't a browser request at all, so none of the
 * browser's secure-context/mixed-content rules apply to it.
 *
 * NO CLIENT SECRET: posts with the existing PUBLIC client id (przma-web) —
 * the one keycloak-auth.ts already uses for the redirect flow — not the
 * confidential `przma-app` client documented in przma-backend's README.
 * A public client has no secret to hold at all, so there's nothing sensitive
 * for this route to carry other than the user's own password, which only
 * ever touches this one request before being discarded.
 */
import { NextRequest, NextResponse } from "next/server";

// Default is the HTTPS public Keycloak (KC_HOSTNAME). This route carries a
// plaintext password, so it must never fall back to an http:// origin.
const KEYCLOAK_URL = process.env.KEYCLOAK_URL || "https://auth.przma.com";
const KEYCLOAK_IS_SECURE = /^https:\/\//i.test(KEYCLOAK_URL) || /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(KEYCLOAK_URL);
const KEYCLOAK_REALM = process.env.KEYCLOAK_REALM || "przma";
const KEYCLOAK_CLIENT_ID = process.env.KEYCLOAK_CLIENT_ID || "przma-web";

export async function POST(req: NextRequest) {
  if (!KEYCLOAK_IS_SECURE) {
    return NextResponse.json(
      { error: "insecure_upstream", error_description: "KEYCLOAK_URL must be https:// — refusing to send a password in clear text" },
      { status: 503 }
    );
  }

  const { username, password } = (await req.json()) as { username?: string; password?: string };

  if (!username || !password) {
    return NextResponse.json({ error: "invalid_request", error_description: "username and password are required" }, { status: 400 });
  }

  const upstream = await fetch(`${KEYCLOAK_URL}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: KEYCLOAK_CLIENT_ID,
      username,
      password,
      scope: "openid profile email",
    }),
  });

  const body = await upstream.text();
  return new NextResponse(body, {
    status: upstream.status,
    headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
  });
}
