/**
 * security.ts
 * ───────────
 * The signed-in person's access profile, API access keys and login sessions.
 *
 * From the backend's schema (authz_types.ex): a key can only be given scopes
 * the person already has, and a key's secret is returned ONCE, at creation —
 * only its prefix can be shown afterwards.
 */
import { BACKEND_GRAPHQL_URL, callOperation } from './gql';
import { friendlyMessage } from './error-codes';
import type { AccessKeyCreated, AccessKeyInfo, AccessProfile, FileCatalogue, PlanChangeResult, SessionInfo, SubscriptionInfo } from './operations.generated';

export type { AccessKeyCreated, AccessKeyInfo, AccessProfile, SessionInfo };

const notNull = <T>(v: T | null | undefined): v is T => v != null;

export async function getMyAccess(token: string): Promise<AccessProfile | null> {
  return (await callOperation('myAccess', {}, token)) ?? null;
}

export async function listAccessKeys(token: string): Promise<AccessKeyInfo[]> {
  return ((await callOperation('myAccessKeys', {}, token)) ?? []).filter(notNull);
}

export interface NewAccessKey {
  name: string;
  scopes: string[];
  /** Lifetime in days; left out = the backend's default for the person's role. */
  days?: number;
}

export async function createAccessKey(input: NewAccessKey, token: string): Promise<AccessKeyCreated> {
  const name = input.name.trim();
  if (!name) throw new Error('give the key a name');
  if (input.scopes.length === 0) throw new Error('choose at least one permission for the key');
  const made = await callOperation(
    'createAccessKey',
    { name, scopes: input.scopes, ...(input.days ? { days: input.days } : {}) },
    token
  );
  if (!made?.key) throw new Error('the backend did not return the key');
  return made;
}

export async function revokeAccessKey(id: string, token: string): Promise<boolean> {
  return (await callOperation('revokeAccessKey', { id }, token)) ?? false;
}

export async function listSessions(token: string): Promise<SessionInfo[]> {
  return ((await callOperation('mySessions', {}, token)) ?? []).filter(notNull);
}

/** The backend has no such call (yet): said apart from every other failure, so the screen can explain it. */
export class NoSelfServicePlan extends Error {
  constructor() {
    super('The backend has no call for changing your own plan yet.');
    this.name = 'NoSelfServicePlan';
  }
}

/** Moving to a bigger plan needs a paid subscription first. */
export class PaymentRequired extends Error {
  constructor() {
    super(friendlyMessage('payment_required')!);
    this.name = 'PaymentRequired';
  }
}

/** My paid plan periods, newest first. */
export async function mySubscriptions(token: string): Promise<SubscriptionInfo[]> {
  return ((await callOperation('mySubscriptions', {}, token)) ?? []).filter(notNull);
}

/** Records a payment for someone and moves them onto that plan. Administrators only. */
export async function recordSubscription(did: string, plan: 'family' | 'business', months: number, paymentRef: string, token: string): Promise<SubscriptionInfo | null> {
  return (await callOperation('adminRecordSubscription', { did, plan, months, ...(paymentRef.trim() ? { paymentRef: paymentRef.trim() } : {}) }, token)) ?? null;
}

/**
 * Changes the signed-in person's OWN plan (individual / family / business). The backend does not offer this today (plans are
 * changed by `adminSetPlan`, administrators only), so this asks for `changeMyPlan(plan)` and, when the backend has no such
 * call, throws NoSelfServicePlan. The day the backend adds it, the Upgrade buttons start working with no change here.
 * Written by hand because the generated catalogue only holds calls the backend has.
 */
export async function changeMyPlan(plan: string, token: string): Promise<PlanChangeResult | null> {
  const res = await fetch(BACKEND_GRAPHQL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      query: 'mutation ChangeMyPlan($plan: String!) { changeMyPlan(plan: $plan) { did plan role storage } }',
      variables: { plan },
    }),
  });
  const json = (await res.json().catch(() => null)) as { data?: { changeMyPlan?: PlanChangeResult | null }; errors?: { message: string }[] } | null;
  const said = json?.errors?.map((e) => e.message).join('; ') ?? '';
  if (/cannot query field|unknown field|undefined field|is not defined/i.test(said) && /changeMyPlan/.test(said)) throw new NoSelfServicePlan();
  if (!res.ok && !said) throw new Error(`changeMyPlan: HTTP ${res.status}`);
  if (/payment_required/.test(said)) throw new PaymentRequired();
  if (said) throw new Error(friendlyMessage(said) ?? said);
  return json?.data?.changeMyPlan ?? null;
}

/** Moves a person to another plan (individual / family / business). Administrators only; the backend refuses anyone else. */
export async function setPlanAsAdmin(did: string, plan: string, token: string): Promise<PlanChangeResult | null> {
  return (await callOperation('adminSetPlan', { did, plan }, token)) ?? null;
}

export async function revokeSession(sid: string, token: string): Promise<boolean> {
  return (await callOperation('revokeMySession', { sid }, token)) ?? false;
}

/** Access keys are a paid feature: asking for them on a plan without it only produces an error. */
export function canUseAccessKeys(access: AccessProfile | null): boolean {
  return !access?.features || access.features.includes('keys.access_keys');
}

/** Sections of the app that need a plan feature the person's plan lacks (an unknown plan hides nothing). */
export function sectionsMissingFromPlan(access: AccessProfile | null): ('chat' | 'circles' | 'calendar')[] {
  const features = access?.features;
  if (!features) return [];
  const has = (f: string) => features.includes(f);
  return [...(has('social.chat') ? [] : (['chat', 'circles'] as const)), ...(has('calendar.basic') ? [] : (['calendar'] as const))];
}

export interface StoredSummary {
  files: number;
  bytes: number;
}

/** What the server holds for me: distinct contents and their total size (the backend's ledger). */
export async function storedSummary(token: string): Promise<StoredSummary> {
  const rows = ((await callOperation('casMeta', {}, token)) ?? []).filter(notNull);
  return { files: rows.length, bytes: rows.reduce((sum, r) => sum + Number(r.sizeBytes ?? 0), 0) };
}

/** The server's own count of my indexed files (null before the first one). */
export async function myCatalogue(token: string): Promise<FileCatalogue | null> {
  return (await callOperation('myCatalogue', {}, token)) ?? null;
}

/**
 * Ends this browser's session on the backend, so signing out frees its place
 * under the plan's device limit. Never fails and never holds up signing out.
 */
export async function endCurrentSession(token: string, timeoutMs = 3000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const revoke = (async () => {
    const current = (await listSessions(token)).find((s) => s.current && s.sid);
    if (current?.sid) await revokeSession(current.sid, token);
  })().catch((err) => console.warn('sign out: the backend session was not ended', err));
  await Promise.race([revoke, new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
  clearTimeout(timer);
}

/** Permissions a new key may be given: the person's own, minus ones that never make sense on a key. */
export function grantableScopes(access: AccessProfile | null): string[] {
  const own = (access?.scopes ?? []).filter(notNull);
  return own.filter((s) => s !== 'auth:register' && !s.startsWith('admin:'));
}
