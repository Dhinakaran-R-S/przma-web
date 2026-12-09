'use client';

import { useState } from 'react';
import { PLAN_LABEL, planName, useAccess } from '@/lib/app-shell/AccessContext';
import { normalizeDid } from '@/lib/backend/chat';
import { NoSelfServicePlan, changeMyPlan, setPlanAsAdmin } from '@/lib/backend/security';
import './plans.css';

/**
 * What each plan includes. These are the backend's own plans (free, premium, business): the role, the features and
 * the limits come from its seed data. The person's CURRENT plan is read live (myAccess) and shown with real numbers.
 */
export const PLANS = [
  {
    code: 'free',
    storage: '5 GB',
    devices: 3,
    includes: ['Calendars, events, sharing and reminders', 'Upload and keep files', 'Chats, circles and contacts', 'Search'],
    notIncluded: ['Access keys for programs'],
  },
  {
    code: 'premium',
    storage: '10 GB',
    devices: 5,
    includes: ['Everything in Basic', 'Access keys for programs (up to 90 days)', 'Date polls and calendar invite links *'],
    notIncluded: [],
  },
  {
    code: 'business',
    storage: '200 GB',
    devices: 10,
    includes: ['Everything in Premium', 'Working hours and free / busy *', 'A public booking page *', 'Access keys up to 180 days'],
    notIncluded: [],
  },
] as const;

const FEATURE_TEXT: Record<string, string> = {
  'calendar.basic': 'Calendars, events, sharing and reminders',
  'calendar.polls': 'Date polls',
  'calendar.share_links': 'Calendar invite links',
  'calendar.business': 'Working hours and free / busy',
  'calendar.booking': 'A public booking page',
  'files.upload': 'Upload and keep files',
  'social.chat': 'Chats and circles',
  'keys.access_keys': 'Access keys for programs',
};

const gb = (bytes: string | null | undefined) => (bytes ? `${(Number(bytes) / 1024 ** 3).toFixed(Number(bytes) >= 10 * 1024 ** 3 ? 0 : 1)} GB` : '—');
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export default function PlansScreen({ did, token }: { did: string; token: string }) {
  const { access, label, isAdmin, refresh } = useAccess();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [other, setOther] = useState('');

  const current = access?.plan ?? '';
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

  const devices = access?.sessionPolicy?.maxDevices;
  const features = (access?.features ?? []).filter((f): f is string => !!f);

  return (
    <div className="oli-content-inner" data-testid="plans">
      <div className="oli-screen-head">
        <h1>Plans</h1>
        <p>Basic, Premium and Business</p>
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
        <p className="oli-hint">* Available on the backend; not in this app yet.</p>

        {asked && !isAdmin && (
          <div className="auth-msg" role="status" data-testid="plans-ask">
            Changing your own plan is not switched on in the backend yet, so this app cannot move you to <strong>{PLAN_LABEL[asked]}</strong>
            by itself. A PRZMA administrator can do it for you. When they do, your menu, limits and settings update here by themselves
            within a few minutes (or when you return to this window).
          </div>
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
          </section>
        )}
      </div>
    </div>
  );
}
