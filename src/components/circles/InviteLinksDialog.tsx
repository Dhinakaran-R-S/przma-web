'use client';

/**
 * A circle's invite links (owner / admin): make one with an expiry, a use limit and an optional read-only setting,
 * copy it, see how many have joined through it, switch it off. (Backend: circle/invite_links.ex.)
 */
import { useCallback, useEffect, useState } from 'react';
import { createInviteLink, inviteLinkUrl, listInviteLinks, revokeInviteLink, type CircleInviteLink } from '@/lib/backend/circles';
import Choices from '@/components/app-shell/Choices';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const EXPIRY = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '1 day' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
];
/** The backend counts time in microseconds. */
const endsLabel = (us: number | null | undefined) => (us ? new Date(us / 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never');

export default function InviteLinksDialog({ circleId, circleName, token, allowAudience = true, onClose }: { circleId: string; circleName: string; token: string; allowAudience?: boolean; onClose: () => void }) {
  const [links, setLinks] = useState<CircleInviteLink[]>([]);
  const [hours, setHours] = useState(168);
  const [maxUses, setMaxUses] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLinks(await listInviteLinks(circleId, token));
    } catch (err) {
      setError(message(err));
    }
  }, [circleId, token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(step: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await step();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const copy = async (code: string, again = false) => {
    try {
      await navigator.clipboard.writeText(inviteLinkUrl(code));
      setNotice(again ? 'Link copied. It is the same link as before: no new one was made.' : 'Link copied.');
    } catch {
      setNotice('Select the address and copy it.');
    }
  };

  /** A link that already does the job: still open, same read-only setting, same limit, not used up. */
  const reusable = (l: CircleInviteLink) =>
    l.status !== 'revoked' && l.status !== 'expired' &&
    !!l.code &&
    !!l.asAudience === readOnly &&
    (l.maxUses || 0) === (Number(maxUses) || 0) &&
    (!l.maxUses || (l.uses ?? 0) < l.maxUses) &&
    (!l.expiresAt || l.expiresAt / 1000 > Date.now());

  const make = () =>
    run(async () => {
      // One link per setting: pressing again copies the same one instead of adding another to the list.
      const existing = links.find(reusable);
      if (existing?.code) {
        await copy(existing.code, true);
        return;
      }
      const made = await createInviteLink(circleId, { expiresInHours: hours, maxUses: Number(maxUses) || undefined, asAudience: readOnly }, token);
      await load();
      if (made.code) await copy(made.code);
    });

  const active = links.filter((l) => l.status !== 'revoked');

  return (
    <div className="oli-modal-overlay" onClick={onClose}>
      <div className="oli-modal invite-dialog" role="dialog" aria-label={`Invite links for ${circleName}`} onClick={(e) => e.stopPropagation()} data-testid="invite-links-dialog">
        <div className="oli-modal-header">
          <h3>Invite links · {circleName}</h3>
          <button className="oli-modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="oli-modal-body">
          <p className="oli-hint">Anyone signed in to PRZMA who opens the link can join. If the circle needs approval, they wait for you to approve them.</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Choices label="Expires after" testId="link-expiry" options={EXPIRY.map((o) => ({ value: String(o.hours), label: o.label }))} value={String(hours)} onChange={(v) => setHours(Number(v))} />
            <input className="oli-input" type="number" min={1} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} placeholder="Most joins (optional)" aria-label="Most joins" data-testid="link-max" />
          </div>
          {allowAudience && (
            <label className="oli-check-row">
              <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} data-testid="link-readonly" /> Everyone who joins is read-only (can read and react, not post)
            </label>
          )}
          <button className="oli-btn oli-btn-primary" style={{ marginTop: 10 }} disabled={busy} onClick={() => void make()} data-testid="link-create">Create and copy link</button>

          <div className="oli-section-title" style={{ marginTop: 16 }}>Links</div>
          {active.length === 0 && <p className="oli-hint" data-testid="no-links">No links yet.</p>}
          <div className="invite-link-list">
          {active.map((l) => (
            <div key={l.code} className="oli-member-row" data-testid="invite-link-row">
              <span className="oli-member-info">
                <span className="oli-member-name invite-link-url">{inviteLinkUrl(l.code ?? '')}</span>
                <span className="oli-hint">
                  {l.status === 'expired' ? 'Expired' : `Until ${endsLabel(l.expiresAt)}`} · {l.uses ?? 0}{l.maxUses ? ` of ${l.maxUses}` : ''} joined{l.asAudience ? ' · read-only' : ''}
                </span>
              </span>
              <button className="oli-btn oli-btn-sm" onClick={() => void copy(l.code ?? '')} data-testid="link-copy">Copy</button>
              <button className="oli-btn oli-btn-sm oli-btn-danger" disabled={busy} onClick={() => void run(async () => { await revokeInviteLink(circleId, l.code ?? '', token); await load(); setNotice('Link switched off.'); })} data-testid="link-revoke">Switch off</button>
            </div>
          ))}

          </div>
          {error && <p className="auth-msg error" role="alert" style={{ marginTop: 10 }}>{error}</p>}
          {notice && <p className="oli-hint" role="status" style={{ marginTop: 10 }} data-testid="link-notice">{notice}</p>}
        </div>
      </div>
    </div>
  );
}
