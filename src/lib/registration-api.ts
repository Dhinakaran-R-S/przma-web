/**
 * registration-api.ts
 * ────────────────────
 * Client for przma_backend's POST /api/v1/registration/complete — confirmed
 * against the real router.ex and registration_controller.ex (both read
 * directly): gated by `:require_did_auth` (KeycloakAuth), and per the
 * controller's own doc comment must be called "once, right after Keycloak
 * registration completes ... NOT on every login" — it provisions all 4
 * spaces (vault/public/circle/professional) and writes the initial profile
 * row via SpaceProvisioner.provision_all.
 *
 * The backend gives the frontend no signal for "this token is from a brand
 * new registration" vs "this is a returning login" — Keycloak's hosted
 * login/registration pages both just redirect back with a token. So the
 * "once" part is enforced here, client-side, with a localStorage flag keyed
 * by tenant_uuid (the JWT's `sub`). Same server URL as profile-api.ts — see
 * that file's top comment for why NEXT_PUBLIC_PRZMA_API_URL exists.
 */

import type { AuthSession } from "./auth";
import { registerWithBackend } from "./backend/ensure-registered";

// Routed through Next.js's /api/przma-proxy rewrite (see next.config.mjs) —
// przma_backend has no CORS plug, so a direct cross-origin browser fetch to
// it is blocked before Keycloak auth even runs.
const PRZMA_API_URL = "/api/przma-proxy";

const REGISTERED_KEY_PREFIX = "przma_registration_complete_";

function registeredKey(tenantUuid: string): string {
  return `${REGISTERED_KEY_PREFIX}${tenantUuid}`;
}

function alreadyCompleted(tenantUuid: string): boolean {
  try {
    return window.localStorage.getItem(registeredKey(tenantUuid)) === "1";
  } catch {
    // Private browsing / storage disabled — fall back to calling every time
    // rather than silently never provisioning the user.
    return false;
  }
}

function markCompleted(tenantUuid: string): void {
  try {
    window.localStorage.setItem(registeredKey(tenantUuid), "1");
  } catch {
    // Nothing to do — worst case this runs again next session.
  }
}

/** POST /api/v1/registration/complete — mirrors RegistrationController.complete:
 *  200 with {"status": "registered", "did", "gid"}, or 422 on provisioning
 *  failure. Idempotent from the caller's perspective: safe to call multiple
 *  times per browser, since it no-ops after the first success (see
 *  alreadyCompleted above) and only re-attempts if that first call failed. */
export async function completeRegistrationIfNeeded(session: AuthSession): Promise<void> {
  if (!session.tenantUuid || alreadyCompleted(session.tenantUuid)) return;

  // The same call the "register and retry" safety net uses, so the two never disagree.
  await registerWithBackend(session.token);

  markCompleted(session.tenantUuid);
}
