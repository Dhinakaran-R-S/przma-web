/**
 * Server-side only: talks to Keycloak for the app's own sign-in and
 * registration forms. Nothing here may be imported by browser code.
 *
 *  - The password goes from the form to this server and on to Keycloak. It is
 *    never stored or logged.
 *  - The long-lived refresh token is kept in an HttpOnly cookie, so page
 *    scripts cannot read it. The browser only gets the short-lived access token.
 *  - Creating accounts needs a Keycloak service account
 *    (KEYCLOAK_ADMIN_CLIENT_ID / _SECRET, role realm-management → manage-users).
 *    These are runtime settings of this server and never reach the browser.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireSecureTarget } from '@/lib/net/secure-url';

export const REFRESH_COOKIE = 'przma_rt';
const COOKIE_PATH = '/api/auth';

function config() {
  const url = requireSecureTarget(process.env.KEYCLOAK_URL || process.env.NEXT_PUBLIC_KEYCLOAK_URL, 'KEYCLOAK_URL');
  const realm = process.env.KEYCLOAK_REALM || process.env.NEXT_PUBLIC_KEYCLOAK_REALM || 'przma';
  return {
    realmUrl: `${url}/realms/${realm}`,
    adminUrl: `${url}/admin/realms/${realm}`,
    clientId: process.env.KEYCLOAK_LOGIN_CLIENT_ID || process.env.NEXT_PUBLIC_KEYCLOAK_CLIENT_ID || 'przma-web',
    clientSecret: process.env.KEYCLOAK_LOGIN_CLIENT_SECRET,
    adminId: process.env.KEYCLOAK_ADMIN_CLIENT_ID,
    adminSecret: process.env.KEYCLOAK_ADMIN_CLIENT_SECRET,
  };
}

export class AuthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

interface Tokens {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_expires_in?: number;
}

const form = (url: string, fields: Record<string, string | undefined>) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(Object.entries(fields).filter((e): e is [string, string] => !!e[1])),
    cache: 'no-store',
  });

/** What Keycloak said, in words a person can act on. */
function refusal(error: string, description: string): AuthError {
  if (/direct access grants|unauthorized_client|invalid_client/i.test(`${error} ${description}`)) {
    return new AuthError(503, 'Sign-in is not set up on the server yet. Please tell your administrator.');
  }
  if (/not fully set up|verify.?email|required action/i.test(description)) {
    return new AuthError(403, 'Your account is not fully set up yet. If you were sent an email to confirm your address, open the link in it, then sign in again.');
  }
  if (/temporarily/i.test(description)) {
    return new AuthError(429, 'Too many wrong attempts, so this account is locked for a few minutes. Please wait and try again.');
  }
  if (/disabled/i.test(description)) return new AuthError(403, 'This account is disabled. Please contact your administrator.');
  if (error === 'invalid_grant') {
    return new AuthError(401, 'Wrong username or password. After several wrong attempts an account is locked for a few minutes.');
  }
  return new AuthError(502, 'The sign-in server could not handle the request. Please try again.');
}

async function token(fields: Record<string, string | undefined>): Promise<Tokens> {
  const c = config();
  const res = await form(`${c.realmUrl}/protocol/openid-connect/token`, {
    client_id: c.clientId,
    client_secret: c.clientSecret,
    ...fields,
  });
  const body = (await res.json().catch(() => ({}))) as Partial<Tokens> & { error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    if (res.status >= 500) throw new AuthError(502, 'The sign-in server is not answering. Please try again.');
    throw refusal(body.error ?? '', body.error_description ?? '');
  }
  return body as Tokens;
}

export const passwordGrant = (username: string, password: string) =>
  token({ grant_type: 'password', username, password, scope: 'openid' });

export const refreshGrant = (refreshToken: string) => token({ grant_type: 'refresh_token', refresh_token: refreshToken });

export async function endSession(refreshToken: string): Promise<void> {
  const c = config();
  await form(`${c.realmUrl}/protocol/openid-connect/logout`, {
    client_id: c.clientId,
    client_secret: c.clientSecret,
    refresh_token: refreshToken,
  });
}

export interface NewAccount {
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  password: string;
}

/** True when new accounts must confirm their email before they can sign in (needs email set up in Keycloak). */
export const requiresEmailConfirmation = (): boolean => process.env.REGISTER_REQUIRE_EMAIL_CONFIRMATION === '1';

/** A short-lived token for the server's own Keycloak account (client credentials). Never leaves the server. */
async function adminToken(): Promise<{ token: string; adminUrl: string }> {
  const c = config();
  if (!c.adminId || !c.adminSecret) {
    throw new AuthError(503, 'This is not set up on the server yet. Please tell your administrator.');
  }
  const grant = await form(`${c.realmUrl}/protocol/openid-connect/token`, {
    grant_type: 'client_credentials',
    client_id: c.adminId,
    client_secret: c.adminSecret,
  });
  const admin = (await grant.json().catch(() => ({}))) as { access_token?: string };
  if (!admin.access_token) throw new AuthError(503, 'This is not set up correctly on the server. Please tell your administrator.');
  return { token: admin.access_token, adminUrl: c.adminUrl };
}

/** Asks Keycloak to email the person a link for a required action (confirm email, choose a new password). */
async function sendActionEmail(adminUrl: string, token: string, userId: string, actions: string[], origin: string | undefined): Promise<boolean> {
  const c = config();
  const query = new URLSearchParams({ lifespan: '1800' });
  if (origin) {
    query.set('client_id', c.clientId);
    query.set('redirect_uri', `${origin}/`);
  }
  const res = await fetch(`${adminUrl}/users/${encodeURIComponent(userId)}/execute-actions-email?${query}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(actions),
    cache: 'no-store',
  });
  return res.ok;
}

/**
 * Creates an ordinary user: no roles, no admin rights, nothing else from the request is passed on.
 * Returns whether the person must still confirm their email before signing in.
 */
export async function createAccount(account: NewAccount, origin?: string): Promise<{ needsConfirmation: boolean }> {
  const { token, adminUrl } = await adminToken();
  const confirm = requiresEmailConfirmation();

  const res = await fetch(`${adminUrl}/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      username: account.username,
      email: account.email,
      firstName: account.firstName,
      lastName: account.lastName,
      enabled: true,
      emailVerified: !confirm,
      ...(confirm ? { requiredActions: ['VERIFY_EMAIL'] } : {}),
      credentials: [{ type: 'password', value: account.password, temporary: false }],
    }),
    cache: 'no-store',
  });
  if (res.status === 201) {
    if (!confirm) return { needsConfirmation: false };
    const id = res.headers.get('location')?.split('/').pop();
    if (!id || !(await sendActionEmail(adminUrl, token, id, ['VERIFY_EMAIL'], origin))) {
      console.error('confirmation email could not be sent (is email set up in Keycloak?)');
      // Do not leave an account that cannot be used (it would wait for an email that never comes): take it back,
      // so the person can try again once email works, or without it.
      if (id) {
        await fetch(`${adminUrl}/users/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }).catch(() => undefined);
      }
      throw new AuthError(502, 'We could not send the confirmation email, so the account was not created. Please try again later, or contact your administrator.');
    }
    return { needsConfirmation: true };
  }
  const body = (await res.json().catch(() => ({}))) as { errorMessage?: string; error_description?: string };
  const said = body.errorMessage || body.error_description || '';
  if (res.status === 409) throw new AuthError(409, 'That username or email is already taken.');
  if (res.status === 400) throw new AuthError(400, /password/i.test(said) ? `Choose a stronger password. ${said}` : said || 'Please check the details.');
  if (res.status === 401 || res.status === 403) {
    throw new AuthError(503, 'Creating accounts is not allowed for the server’s Keycloak account yet. Please tell your administrator.');
  }
  throw new AuthError(502, 'The account could not be created. Please try again.');
}

/**
 * Emails a "choose a new password" link. Says nothing about whether the account exists:
 * the caller always answers the same, so this cannot be used to find out who has one.
 */
export async function sendPasswordReset(identifier: string, origin?: string): Promise<void> {
  const { token, adminUrl } = await adminToken();
  const key = identifier.includes('@') ? 'email' : 'username';
  const res = await fetch(`${adminUrl}/users?${new URLSearchParams({ [key]: identifier, exact: 'true' })}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  const users = (res.ok ? await res.json().catch(() => []) : []) as { id?: string; enabled?: boolean }[];
  const user = users.find((u) => u.id && u.enabled !== false);
  if (!user?.id) return;
  if (!(await sendActionEmail(adminUrl, token, user.id, ['UPDATE_PASSWORD'], origin))) {
    console.error('password-reset email could not be sent (is email set up in Keycloak?)');
  }
}

// ── request guards ──────────────────────────────────────────────────────

/**
 * Only our own pages may call these routes. The custom header cannot be sent
 * cross-site without a CORS preflight, which is never granted.
 */
export function requireOwnPage(req: NextRequest): void {
  if (req.headers.get('x-przma-auth') !== '1') throw new AuthError(403, 'Request refused.');
  // Defence in depth: browsers say where a request came from, and it must be this site.
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') throw new AuthError(403, 'Request refused.');
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (origin && host) {
    let from = '';
    try {
      from = new URL(origin).host;
    } catch {
      /* not a URL: refused below */
    }
    if (from !== host) throw new AuthError(403, 'Request refused.');
  }
}

/** This site's own address, for the links in emails. */
export function ownOrigin(req: NextRequest): string | undefined {
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (!host) return undefined;
  const proto = req.headers.get('x-forwarded-proto')?.split(',')[0] || (process.env.NODE_ENV === 'production' ? 'https' : 'http');
  return `${proto}://${host}`;
}

const hits = new Map<string, number[]>();

/** A modest brake on guessing and mass sign-ups; Keycloak's own brute-force detection should be on too. */
export function limit(key: string, max: number, windowMs: number, now = Date.now()): void {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) throw new AuthError(429, 'Too many attempts. Please wait a few minutes and try again.');
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
}

export const clientAddress = (req: NextRequest): string => req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';

export async function jsonBody(req: NextRequest): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') throw new AuthError(400, 'Please check the details.');
  return body as Record<string, unknown>;
}

export const text = (value: unknown, max: number): string => (typeof value === 'string' && value.length <= max ? value : '');

// ── responses ───────────────────────────────────────────────────────────

const cookie = (value: string, maxAge: number | undefined) => ({
  name: REFRESH_COOKIE,
  value,
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  path: COOKIE_PATH,
  ...(maxAge === undefined ? {} : { maxAge }),
});

export function signedIn(tokens: Tokens): NextResponse {
  const res = NextResponse.json({ accessToken: tokens.access_token, expiresIn: tokens.expires_in }, { headers: { 'Cache-Control': 'no-store' } });
  if (tokens.refresh_token) res.cookies.set(cookie(tokens.refresh_token, tokens.refresh_expires_in || undefined));
  return res;
}

export function signedOut(status = 200, message?: string): NextResponse {
  const res = NextResponse.json(message ? { message } : {}, { status, headers: { 'Cache-Control': 'no-store' } });
  res.cookies.set(cookie('', 0));
  return res;
}

export function failed(err: unknown): NextResponse {
  if (err instanceof AuthError) return NextResponse.json({ message: err.message }, { status: err.status });
  // Never log the request: it carries a password.
  console.error('auth route failed:', err instanceof Error ? err.message : err);
  return NextResponse.json({ message: 'Something went wrong. Please try again.' }, { status: 500 });
}
