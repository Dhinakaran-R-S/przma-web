'use client';

import { useCallback, useEffect, useState } from 'react';
import { PLAN_LABEL, planCode, planName, useAccess } from '@/lib/app-shell/AccessContext';
import { normalizeDid } from '@/lib/backend/chat';
import { NoSelfServicePlan, PaymentRequired, changeMyPlan, mySubscriptions, recordSubscription, setPlanAsAdmin } from '@/lib/backend/security';
import type { SubscriptionInfo } from '@/lib/backend/operations.generated';
import Choices from '@/components/app-shell/Choices';
import './plans.css';

/**
 * What each plan includes. These are the backend's own plans (individual, family, business): the role, the features and
 * the limits come from its seed data. The person's CURRENT plan is read live (myAccess) and shown with real numbers.
 */
export const PLANS = [
  {
    code: 'individual',
    storage: '5 GB',
    devices: 3,
    includes: ['Calendars, schedules, sharing and reminders', 'Upload and keep files', 'Chats, circles and contacts', 'Search'],
    notIncluded: ['Access keys for programs'],
  },
  {
    code: 'family',
    storage: '10 GB',
    devices: 5,
    includes: ['Everything in Individual', 'Access keys for programs (up to 90 days)', 'Date polls and calendar invite links *'],
    notIncluded: [],
  },
  {
    code: 'business',
    storage: '200 GB',
    devices: 10,
    includes: ['Everything in Family', 'Working hours and free / busy *', 'A public booking page *', 'Access keys up to 180 days'],
    notIncluded: [],
  },
] as const;

const FEATURE_TEXT: Record<string, string> = {
  'calendar.basic': 'Calendars, schedules, sharing and reminders',
  'calendar.polls': 'Date polls',
  'calendar.share_links': 'Calendar invite links',
  'calendar.business': 'Working hours and free / busy',
  'calendar.booking': 'A public booking page',
  'files.upload': 'Upload and keep files',
  'social.chat': 'Chats and circles',
  'keys.access_keys': 'Access keys for programs',
};

const gb = (bytes: string | null | undefined) => (bytes ? `${(Number(bytes) / 1024 ** 3).toFixed(Number(bytes) >= 10 * 1024 ** 3 ? 0 : 1)} GB` : '—');
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export default function PlansScreen({ did, token }: { did: string; token: string }) {
  const { access, label, isAdmin, refresh } = useAccess();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [unpaid, setUnpaid] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<SubscriptionInfo[]>([]);
  const [payPlan, setPayPlan] = useState<'family' | 'business'>('family');
  const [months, setMonths] = useState('1');
  const [paymentRef, setPaymentRef] = useState('');

  const loadSubscriptions = useCallback(async () => {
    try {
      setSubscriptions(await mySubscriptions(token));
    } catch {
      setSubscriptions([]); // only a record of payments: the plans work without it
    }
  }, [token]);
  useEffect(() => void loadSubscriptions(), [loadSubscriptions]);

  const current = planCode(access?.plan);
  const order = PLANS.map((p) => p.code as string);

  async function switchMine(code: string) {
    if (!window.confirm(`Switch your own account to the ${planName(code)} plan?`)) return;
    setBusy(code);
    setError(null);
    setNotice(null);
    try {
      await setPlanAsAdmin(did, code, token);
      await refresh();
      setNotice(`You are now on the ${planName(code)} plan. Your menu, limits and settings follow it straight away.`);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  /** A person changing their own plan: the backend decides, and says so plainly when it does not offer it. */
  async function upgrade(code: string) {
    setAsked(null);
    setUnpaid(null);
    setError(null);
    setNotice(null);
    if (!window.confirm(`Switch your plan to ${planName(code)}?`)) return;
    setBusy(code);
    try {
      await changeMyPlan(code, token);
      await refresh();
      setNotice(`You are now on the ${planName(code)} plan. Your menu, limits and settings follow it straight away.`);
    } catch (err) {
      if (err instanceof NoSelfServicePlan) setAsked(code);
      else if (err instanceof PaymentRequired) setUnpaid(code);
      else setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  async function switchOther(code: string) {
    const target = normalizeDid(other);
    if (!target) return setError('Enter a username (letters, numbers, . _ - only).');
    if (!window.confirm(`Move ${target.replace(/^did:przma:/, '')} to the ${planName(code)} plan?`)) return;
    setBusy(`other-${code}`);
    setError(null);
    setNotice(null);
    try {
      const done = await setPlanAsAdmin(target, code, token);
      if (target === did) await refresh();
      setNotice(`${target.replace(/^did:przma:/, '')} is now on ${planName(done?.plan ?? code)}${done?.role ? ` (role ${done.role})` : ''}.`);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  async function recordPayment() {
    const target = normalizeDid(other);
    const count = Number(months);
    if (!target) return setError('Enter a username (letters, numbers, . _ - only).');
    if (!Number.isInteger(count) || count < 1 || count > 36) return setError('Months must be a number from 1 to 36.');
    const who = target.replace(/^did:przma:/, '');
    if (!window.confirm(`Record a payment of ${count} ${count === 1 ? 'month' : 'months'} of ${planName(payPlan)} for ${who}? They move to that plan now.`)) return;
    setBusy('payment');
    setError(null);
    setNotice(null);
    try {
      const done = await recordSubscription(target, payPlan, count, paymentRef, token);
      if (target === did) await Promise.all([refresh(), loadSubscriptions()]);
      setPaymentRef('');
      setNotice(`Payment recorded: ${who} has ${planName(done?.plan ?? payPlan)}${done?.paidUntil ? ` until ${day(done.paidUntil)}` : ''}.`);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  const devices = access?.sessionPolicy?.maxDevices;
  const features = (access?.features ?? []).filter((f): f is string => !!f);

  return (
    <div className="oli-content-inner" data-testid="plans">
      <div className="oli-screen-head">
        <h1>Plans</h1>
        <p>Individual, Family and Business</p>
      </div>

      <div className="plans-body">
        {error && <div className="auth-msg error" role="alert" data-testid="plans-error">{error}</div>}
        {notice && <div className="auth-msg" role="status" data-testid="plans-notice">{notice}</div>}

        <section className="plans-now" data-testid="plan-now">
          <h2>
            Your plan: <strong data-testid="plan-now-name">{label || '…'}</strong>
            {isAdmin && <span className="oli-role-pill">Admin</span>}
          </h2>
          {access && (
            <p className="oli-hint">
              Storage {access.usedPercent != null ? `${Math.round(access.usedPercent)}% of ${gb(access.quotaBytes)} used` : gb(access.quotaBytes)}
              {devices ? ` · up to ${devices} signed-in devices` : ''}
              {' · '}
              {access.status}
            </p>
          )}
          {features.length > 0 && (
            <ul className="plans-list" data-testid="plan-now-features">
              {features.map((f) => (
                <li key={f}>{FEATURE_TEXT[f] ?? f}</li>
              ))}
            </ul>
          )}
        </section>

        <div className="plans-cards">
          {PLANS.map((p) => {
            const mine = p.code === current;
            const higher = order.indexOf(p.code) > order.indexOf(current);
            return (
              <section key={p.code} className={`plans-card${mine ? ' current' : ''}`} data-testid={`plan-${p.code}`} aria-current={mine ? 'true' : undefined}>
                <h3>
                  {PLAN_LABEL[p.code]}
                  {mine && <span className="oli-role-pill" data-testid="plan-current-tag">Your plan</span>}
                </h3>
                <p className="oli-hint">{p.storage} storage · {p.devices} devices</p>
                <ul className="plans-list">
                  {p.includes.map((t) => <li key={t}>{t}</li>)}
                  {p.notIncluded.map((t) => <li key={t} className="no">{t}: not included</li>)}
                </ul>
                {mine ? (
                  <button className="ghost-btn" disabled>Current plan</button>
                ) : isAdmin ? (
                  <button className="ghost-btn" onClick={() => void switchMine(p.code)} disabled={!!busy} data-testid={`switch-${p.code}`}>
                    {busy === p.code ? 'Switching…' : `Switch to ${PLAN_LABEL[p.code]}`}
                  </button>
                ) : (
                  <button className="ghost-btn" onClick={() => void upgrade(p.code)} disabled={!!busy} data-testid={`switch-${p.code}`}>
                    {busy === p.code ? 'Switching…' : higher ? `Upgrade to ${PLAN_LABEL[p.code]}` : `Move to ${PLAN_LABEL[p.code]}`}
                  </button>
                )}
              </section>
            );
          })}
        </div>
        <p className="oli-hint">* Coming soon.</p>

        {asked && !isAdmin && (
          <div className="auth-msg" role="status" data-testid="plans-ask">
            Changing your own plan is not switched on in the backend yet, so this app cannot move you to <strong>{PLAN_LABEL[asked]}</strong>
            by itself. A PRZMA administrator can do it for you. When they do, your menu, limits and settings update here by themselves
            within a few minutes (or when you return to this window).
          </div>
        )}

        {unpaid && !isAdmin && (
          <div className="auth-msg error" role="alert" data-testid="plans-payment">
            <strong>Payment needed.</strong> {PLAN_LABEL[unpaid]} has to be paid for before you can switch to it. Payments are not
            taken inside the app yet: a PRZMA administrator records your payment, and your plan changes then.
          </div>
        )}

        {subscriptions.length > 0 && (
          <section className="plans-now" data-testid="subscriptions">
            <h3>Your payments</h3>
            <ul className="plans-list">
              {subscriptions.map((s) => (
                <li key={s.id ?? `${s.plan}-${s.paidFrom}`}>
                  {planName(s.plan)}: {s.paidFrom ? day(s.paidFrom) : '—'} to {s.paidUntil ? day(s.paidUntil) : '—'} · {s.active ? 'active' : s.status === 'paid' ? 'ended' : s.status}
                  {s.paymentRef ? ` · ref ${s.paymentRef}` : ''}
                </li>
              ))}
            </ul>
          </section>
        )}

        {isAdmin && (
          <section className="plans-admin" data-testid="plans-admin">
            <h3>Change another person’s plan</h3>
            <p className="oli-hint">Administrators only. The person’s role, storage limit and features change together.</p>
            <div className="plans-admin-row">
              <input className="oli-input" placeholder="Username" aria-label="Username" value={other} onChange={(e) => setOther(e.target.value)} data-testid="plans-other" />
              {PLANS.map((p) => (
                <button key={p.code} className="ghost-btn" onClick={() => void switchOther(p.code)} disabled={!other.trim() || !!busy} data-testid={`other-${p.code}`}>
                  {PLAN_LABEL[p.code]}
                </button>
              ))}
            </div>
            <h3>Record a payment</h3>
            <p className="oli-hint">For the username above. Records the paid months and moves them to the plan.</p>
            <Choices label="Paid plan" testId="pay-plan" options={[{ value: 'family', label: 'Family' }, { value: 'business', label: 'Business' }]} value={payPlan} onChange={(v) => setPayPlan(v as 'family' | 'business')} />
            <div className="plans-admin-row">
              <input className="oli-input" type="number" min={1} max={36} aria-label="Months paid" value={months} onChange={(e) => setMonths(e.target.value)} data-testid="pay-months" />
              <input className="oli-input" placeholder="Payment reference (optional)" aria-label="Payment reference" value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} data-testid="pay-ref" />
              <button className="ghost-btn" onClick={() => void recordPayment()} disabled={!other.trim() || !!busy} data-testid="pay-record">
                {busy === 'payment' ? 'Recording…' : 'Record payment'}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
