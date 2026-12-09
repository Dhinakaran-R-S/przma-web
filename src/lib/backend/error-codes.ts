/**
 * error-codes.ts
 * ──────────────
 * What each backend refusal means, in words a person can act on
 * (the "Error codes" sheet of the backend's API inventory).
 *
 * The backend names the refusal in `extensions.code`; some answers carry it as the
 * message text instead, so both are read.
 */

const FRIENDLY: Record<string, string> = {
  scope_denied: 'Your account’s role does not include this.',
  feature_not_in_plan: 'Your plan does not include this feature. Upgrade your plan to use it.',
  rate_limited: 'Too many requests in a short time. Please wait a moment and try again.',
  quota_exceeded: 'Your storage is full. Free some space or upgrade your plan.',
  account_suspended: 'This account has been suspended. Please contact support.',
  storage_migrating: 'Your storage is being moved. Please try again in a few minutes.',
  authz_unavailable: 'The service is busy right now. Please try again later.',
  endpoint_not_registered: 'This feature is switched off right now.',
  endpoint_disabled: 'This feature is switched off right now.',
  unauthorized: 'Your sign-in is no longer valid. Please sign in again.',
};

/** Codes the app acts on elsewhere (sign-out, registration), so their text is left as the backend wrote it. */
const HANDLED_ELSEWHERE = new Set(['session_expired', 'session_revoked', 'account_not_registered']);

/** The refusal code of an error answer: extensions.code first, else a message that is just the code. */
export function codeOf(error: { message?: string; extensions?: { code?: unknown } } | null | undefined): string | null {
  const fromExtension = error?.extensions?.code;
  if (typeof fromExtension === 'string' && fromExtension) return fromExtension;
  const text = (error?.message ?? '').trim();
  return text in FRIENDLY || HANDLED_ELSEWHERE.has(text) ? text : null;
}

/** The message to show for a refusal, or null when the code is not one we explain. */
export function friendlyMessage(code: string | null | undefined): string | null {
  return code ? (FRIENDLY[code] ?? null) : null;
}

/** HTTP statuses that mean the same as a code when the body has none. */
export function codeFromStatus(status: number): string | null {
  if (status === 429) return 'rate_limited';
  if (status === 413) return 'quota_exceeded';
  return null;
}
