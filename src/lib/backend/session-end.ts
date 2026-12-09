/**
 * session-end.ts
 * ──────────────
 * The backend can end a sign-in on its own, while Keycloak still thinks the person
 * is signed in: the plan's device limit is passed, the session is signed out from
 * another device, or it is too old / idle for too long. Every call is then refused
 * with `session_revoked` or `session_expired`, and keeping the same Keycloak
 * session would be refused for ever.
 *
 * Any request that sees this reports it here; the app then signs the person out
 * properly and tells them why.
 */

export type SessionEndReason = 'session_revoked' | 'session_expired';

const NOTICE_KEY = 'przma.sessionEnded';

/** The reason, if this error (or error list, or message) says the backend ended the session. */
export function sessionEndReason(input: unknown): SessionEndReason | null {
  if (!input) return null;
  if (typeof input === 'string') {
    if (input.includes('session_revoked')) return 'session_revoked';
    if (input.includes('session_expired')) return 'session_expired';
    return null;
  }
  if (Array.isArray(input)) return input.map(sessionEndReason).find(Boolean) ?? null;
  if (typeof input === 'object') {
    const o = input as { message?: unknown; error?: unknown; errors?: unknown; code?: unknown; extensions?: { code?: unknown } };
    return sessionEndReason(o.message) ?? sessionEndReason(o.error) ?? sessionEndReason(o.errors) ?? sessionEndReason(o.code) ?? sessionEndReason(o.extensions?.code);
  }
  return null;
}

type Listener = (reason: SessionEndReason) => void;
const listeners = new Set<Listener>();

export function onSessionEnded(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Called with every failed request; does nothing for ordinary errors. */
export function reportIfSessionEnded(err: unknown): void {
  const reason = sessionEndReason(err);
  if (reason) listeners.forEach((l) => l(reason));
}

/** Kept across the trip to Keycloak and back, so the sign-in screen can explain. */
export function rememberSessionEnd(reason: SessionEndReason): void {
  try {
    sessionStorage.setItem(NOTICE_KEY, reason);
  } catch {
    /* storage blocked: the person is still signed out, just without the explanation */
  }
}

export function readSessionEndNotice(): string | null {
  try {
    const reason = sessionStorage.getItem(NOTICE_KEY);
    if (reason === 'session_revoked') {
      return 'You were signed out because this sign-in was ended: either from another device, or because your plan’s device limit was reached.';
    }
    if (reason === 'session_expired') return 'Your sign-in expired. Please sign in again.';
    return null;
  } catch {
    return null;
  }
}

export function clearSessionEndNotice(): void {
  try {
    sessionStorage.removeItem(NOTICE_KEY);
  } catch {
    /* nothing to clear */
  }
}
