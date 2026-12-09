/**
 * ensure-registered.ts
 * ────────────────────
 * Makes a brand-new person's first requests work even when they arrive before
 * their account has been set up on the backend.
 *
 * The backend refuses every call from an account it has not registered yet with
 * `account_not_registered` ("Call completeRegistration first"). The app registers
 * the account in the background right after sign-in, but a screen can ask for data
 * a moment sooner. Instead of showing that error, a request that gets it registers
 * the account and tries again, once.
 *
 *  - Registration is safe to repeat (the backend's own docs say so).
 *  - Calls made at the same moment share ONE registration request.
 *  - A request is retried only once, so a genuine, lasting refusal still shows up
 *    instead of looping.
 *  - If registration itself fails, that reason is shown and not retried for a few
 *    seconds, so a broken backend is not hammered by every screen at once.
 */

import { reportIfSessionEnded } from './session-end';

export const REGISTRATION_URL = '/api/przma-proxy/api/v1/registration/complete';
export const NOT_REGISTERED = 'account_not_registered';
const COOLDOWN_MS = 5_000;

/** True when an error (or error list, or message) is the backend's "register first" refusal. */
export function isNotRegistered(input: unknown): boolean {
  if (!input) return false;
  if (typeof input === 'string') return input.includes(NOT_REGISTERED);
  if (Array.isArray(input)) return input.some(isNotRegistered);
  if (typeof input === 'object') {
    const o = input as { message?: unknown; error?: unknown; errors?: unknown; code?: unknown; extensions?: { code?: unknown } };
    return isNotRegistered(o.message) || isNotRegistered(o.error) || isNotRegistered(o.errors) || isNotRegistered(o.code) || isNotRegistered(o.extensions?.code);
  }
  return false;
}

let inflight: Promise<void> | null = null;
let lastFailure: { at: number; error: Error } | null = null;

/** Tests only: forget any registration in progress and any recent failure. */
export function resetRegistrationState(): void {
  inflight = null;
  lastFailure = null;
}

/**
 * Registers the signed-in account on the backend. Concurrent callers share one request.
 * Throws `completeRegistration: HTTP <status> — <reason>` when the backend refuses.
 */
export function registerWithBackend(token: string): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    const res = await fetch(REGISTRATION_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(`completeRegistration: HTTP ${res.status} — ${body.error ?? 'unknown error'}`);
    }
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * Runs a request; if the backend says the account is not registered, registers it and
 * runs the request once more. Anything else is passed through untouched.
 *
 * Every backend request goes through here, so it is also where a sign-in the
 * backend has ended (session-end.ts) is noticed.
 */
export async function withRegistration<T>(token: string, run: () => Promise<T>): Promise<T> {
  try {
    return await registerAndRetry(token, run);
  } catch (err) {
    reportIfSessionEnded(err);
    throw err;
  }
}

async function registerAndRetry<T>(token: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isNotRegistered(err)) throw err;
    if (lastFailure && Date.now() - lastFailure.at < COOLDOWN_MS) throw lastFailure.error;
    try {
      await registerWithBackend(token);
      lastFailure = null;
    } catch (regErr) {
      lastFailure = { at: Date.now(), error: regErr as Error };
      throw regErr;
    }
    return run(); // one retry: if it is refused again, that is shown as it is
  }
}
