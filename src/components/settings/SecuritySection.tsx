'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  canUseAccessKeys,
  createAccessKey,
  getMyAccess,
  grantableScopes,
  listAccessKeys,
  listSessions,
  myCatalogue,
  revokeAccessKey,
  revokeSession,
  storedSummary,
  type AccessKeyInfo,
  type AccessProfile,
  type SessionInfo,
  type StoredSummary,
} from '@/lib/backend/security';
import { sizeLabel } from '@/components/commons/CommonsContainer';

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '—');

/** Plan, access keys and signed-in devices, from the backend. */
export default function SecuritySection({ token }: { token: string }) {
  const [access, setAccess] = useState<AccessProfile | null>(null);
  const [keys, setKeys] = useState<AccessKeyInfo[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [days, setDays] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stored, setStored] = useState<StoredSummary | null>(null);
  const [indexed, setIndexed] = useState<Awaited<ReturnType<typeof myCatalogue>>>(null);

  const load = useCallback(async () => {
    // Each part loads on its own, so one refused call doesn't blank the others.
    const accessCall = getMyAccess(token);
    const keysCall = accessCall
      .catch(() => null)
      .then((mine) => (canUseAccessKeys(mine) ? listAccessKeys(token) : Promise.resolve([])));
    const [a, k, s] = await Promise.allSettled([accessCall, keysCall, listSessions(token)]);
    // Extra information only: a failure here is not worth an error banner.
    void storedSummary(token).then(setStored).catch(() => setStored(null));
    void myCatalogue(token).then(setIndexed).catch(() => setIndexed(null));
    if (a.status === 'fulfilled') setAccess(a.value);
    if (k.status === 'fulfilled') setKeys(k.value);
    if (s.status === 'fulfilled') setSessions(s.value);
    const failed = [a, k, s].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    setError(failed ? msg(failed.reason) : null);
    setLoaded(true);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const scopes = grantableScopes(access);
  const keysAllowed = canUseAccessKeys(access);
  const maxDevices = access?.sessionPolicy?.maxDevices;

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const made = await createAccessKey({ name, scopes: picked, days: days ? Number(days) : undefined }, token);
      setSecret(made.key ?? null);
      setName('');
      setPicked([]);
      setDays('');
      await load();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }

  async function revokeKey(id: string) {
    try {
      await revokeAccessKey(id, token);
      await load();
    } catch (err) {
      setError(msg(err));
    }
  }

  async function signOutDevice(sid: string) {
    try {
      await revokeSession(sid, token);
      await load();
    } catch (err) {
      setError(msg(err));
    }
  }

  return (
    <div className="settings-section" style={{ padding: '0 15px 24px', display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="security">
      {!loaded && <p className="oli-hint">Loading…</p>}
      {error && <div className="auth-msg error" role="alert">{error}</div>}

      {access && (
        <div className="form-group" data-testid="plan">
          <label className="form-label">Plan</label>
          <div>
            {(access.plan ?? '').replace(/^./, (c) => c.toUpperCase())} plan{access.status && access.status !== 'active' ? ` · ${access.status}` : ''}
            {access.usedPercent != null && <> · {Math.round(access.usedPercent)}% of your storage used</>}
          </div>
          {stored && (
            <p className="oli-hint" data-testid="stored">
              Stored for you: {stored.files} {stored.files === 1 ? 'file' : 'files'}, {sizeLabel(stored.bytes)}
            </p>
          )}
          {indexed && (
            <p className="oli-hint" data-testid="indexed">
              Files indexed: {indexed.privateCount ?? 0} private, {indexed.publicCount ?? 0} public, {indexed.businessCount ?? 0} business
            </p>
          )}
        </div>
      )}

      <div className="form-group">
        <label className="form-label">Signed-in devices</label>
        {!!maxDevices && (
          <p className="oli-hint" data-testid="device-limit">
            Your plan allows {maxDevices} {maxDevices === 1 ? 'device' : 'devices'} at a time. Signing in on one more signs
            out the one used longest ago.
          </p>
        )}
        {sessions.length === 0 && loaded && <p className="oli-hint">No other devices are signed in.</p>}
        {sessions.map((s) => (
          <div key={s.sid} className="oli-member-row" data-testid="session-row">
            <span className="oli-member-info">
              <span className="oli-member-name">{s.device || s.userAgent || 'Unknown device'} {s.current && <span className="oli-role-pill">this device</span>}</span>
              <span className="oli-hint">{s.ip ?? ''} · last seen {when(s.lastSeenAt)}</span>
            </span>
            {!s.current && s.sid && (
              <button className="ghost-btn danger" onClick={() => void signOutDevice(s.sid!)} data-testid="session-revoke">Sign out</button>
            )}
          </div>
        ))}
      </div>

      {!keysAllowed && (
        <div className="form-group" data-testid="keys-not-in-plan">
          <label className="form-label">Access keys</label>
          <p className="oli-hint">Access keys are not part of the {access?.plan} plan.</p>
        </div>
      )}

      {keysAllowed && (
      <>
      <div className="form-group">
        <label className="form-label">Access keys</label>
        {keys.length === 0 && loaded && <p className="oli-hint">No access keys yet.</p>}
        {keys.map((k) => (
          <div key={k.id} className="oli-member-row" data-testid="key-row">
            <span className="oli-member-info">
              <span className="oli-member-name">{k.name} <code>{k.keyPrefix}…</code> {k.revokedAt && <span className="oli-role-pill">revoked</span>}</span>
              <span className="oli-hint">{(k.scopes ?? []).join(', ')} · last used {when(k.lastUsedAt)} · expires {when(k.expiresAt)}</span>
            </span>
            {!k.revokedAt && k.id && (
              <button className="ghost-btn danger" onClick={() => void revokeKey(k.id!)} data-testid="key-revoke">Revoke</button>
            )}
          </div>
        ))}
      </div>

      {secret && (
        <div className="auth-msg" role="status" data-testid="new-key-secret">
          Copy this key now — it is shown only once:
          <br />
          <code style={{ wordBreak: 'break-all' }}>{secret}</code>
          <br />
          <button className="ghost-btn" onClick={() => setSecret(null)}>I have copied it</button>
        </div>
      )}

      <div className="form-group">
        <label className="form-label" htmlFor="key-name">New access key</label>
        <input id="key-name" className="auth-input" placeholder="Name, e.g. Backup script" value={name} onChange={(e) => setName(e.target.value)} data-testid="key-name" />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, margin: '8px 0' }}>
          {scopes.map((s) => (
            <label key={s} className="oli-check-row">
              <input
                type="checkbox"
                checked={picked.includes(s)}
                onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, s] : cur.filter((x) => x !== s)))}
                data-testid={`scope-${s}`}
              />{' '}
              {s}
            </label>
          ))}
        </div>
        <input className="auth-input" type="number" min={1} placeholder="Valid for (days, optional)" value={days} onChange={(e) => setDays(e.target.value)} aria-label="Valid for days" />
        <button className="ghost-btn" onClick={() => void create()} disabled={busy || !name.trim() || picked.length === 0} data-testid="key-create">
          {busy ? 'Creating…' : 'Create key'}
        </button>
      </div>
      </>
      )}
    </div>
  );
}
