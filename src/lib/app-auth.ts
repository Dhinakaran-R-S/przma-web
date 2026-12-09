/**
 * Browser side of the app's own sign-in (see lib/server/keycloak-server.ts).
 * The access token lives in memory only; the refresh token is in an HttpOnly
 * cookie this code cannot read.
 */
import type { AuthSession } from './auth';

let current: { session: AuthSession; expiresAt: number } | null = null;
let refreshing: Promise<AuthSession | null> | null = null;

/** The same identity the backend derives from the token. */
export function sessionFromToken(token: string): AuthSession | null {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(part + '='.repeat((4 - (part.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as {
      preferred_username?: string;
      sub?: string;
      realm_access?: { roles?: string[] };
      email_verified?: boolean;
    };
    if (!claims.preferred_username) return null;
    const roles = claims.realm_access?.roles ?? [];
    return {
      did: `did:przma:${claims.preferred_username}`,
      nickname: claims.preferred_username,
      token,
      isVerified: Boolean(claims.email_verified),
      tenantUuid: claims.sub ?? '',
      storageTier: roles.includes('tier3-user') ? 3 : roles.includes('tier2-user') ? 2 : 1,
    };
  } catch {
    return null;
  }
}

const call = (path: string, body?: unknown) =>
  fetch(`/api/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-przma-auth': '1' },
    body: JSON.stringify(body ?? {}),
    credentials: 'same-origin',
  });

function keep(body: { accessToken?: string; expiresIn?: number }): AuthSession | null {
  const session = body.accessToken ? sessionFromToken(body.accessToken) : null;
  current = session ? { session, expiresAt: Date.now() + (body.expiresIn ?? 60) * 1000 } : null;
  return session;
}

/** Either a signed-in session, or something to tell the person (an email to confirm). */
export type SignInOutcome = { session: AuthSession } | { notice: string };

async function submit(path: 'login' | 'register', fields: object): Promise<SignInOutcome> {
  const res = await call(path, fields);
  const body = (await res.json().catch(() => ({}))) as { accessToken?: string; expiresIn?: number; message?: string };
  if (res.status === 202 && body.message) return { notice: body.message };
  const session = res.ok ? keep(body) : null;
  if (!session) throw new Error(body.message || 'Sign-in failed. Please try again.');
  return { session };
}

export const signInWithPassword = (username: string, password: string) => submit('login', { username, password });

export const registerAccount = (
  account: { username: string; email: string; firstName: string; lastName: string; password: string },
  check: { website: string; fillMs: number }
) => submit('register', { ...account, ...check });

/** Asks for an email with a link to choose a new password. The answer is the same whether or not the account exists. */
export async function requestPasswordReset(identifier: string): Promise<string> {
  const res = await call('forgot', { identifier });
  const body = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new Error(body.message || 'Could not send the email. Please try again.');
  return body.message ?? '';
}

async function renew(): Promise<AuthSession | null> {
  try {
    const res = await call('refresh');
    if (res.ok) return keep(await res.json());
    if (res.status === 401) {
      current = null;
      return null;
    }
  } catch (err) {
    console.warn('could not renew the sign-in:', err);
  }
  // A passing problem must not sign anyone out while the token still works.
  return current && current.expiresAt > Date.now() ? current.session : null;
}

/** One renewal at a time, in this tab and across tabs (a refresh token may be single-use). */
function renewOnce(): Promise<AuthSession | null> {
  refreshing ??= (async () => {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    return locks ? await locks.request('przma-auth-refresh', renew) : await renew();
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** On page load: is there a sign-in to carry on with? */
export const restoreSession = (): Promise<AuthSession | null> => renewOnce();

export async function freshSession(minValiditySeconds = 30): Promise<AuthSession | null> {
  if (current && current.expiresAt - Date.now() > minValiditySeconds * 1000) return current.session;
  return renewOnce();
}

export async function signOut(): Promise<void> {
  current = null;
  await call('logout').catch((err) => console.warn('sign-out request failed:', err));
}
