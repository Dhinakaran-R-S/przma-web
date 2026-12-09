'use client';

/**
 * Share one vault file: to the Commons, into a circle, or by a link (backend: vault/file_sharing.ex).
 * The link's address is shown once, right after it is made: the backend keeps only a fingerprint of it.
 */
import { nameFor } from '@/lib/app-shell/names';
import { useCallback, useEffect, useState } from 'react';
import { listMyCircles, type Circle } from '@/lib/backend/circles';
import { normalizeDid } from '@/lib/backend/chat';
import {
  createShareLink,
  listShareLinks,
  revokeShareLink,
  shareToCircle,
  shareToCommons,
  shareUrl,
  type FileShareLink,
  type LinkAudience,
} from '@/lib/backend/file-sharing';

type Way = 'commons' | 'circle' | 'link';
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

const EXPIRY: { hours: number; label: string }[] = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '1 day' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
];

export default function ShareFileModal({ fileId, name, token, onClose, onDone }: { fileId: string; name: string; token: string; onClose: () => void; onDone?: (note: string) => void }) {
  const [way, setWay] = useState<Way>('commons');
  const [circles, setCircles] = useState<Circle[]>([]);
  const [circleId, setCircleId] = useState('');
  const [caption, setCaption] = useState('');
  const [audience, setAudience] = useState<LinkAudience>('przma_users');
  const [who, setWho] = useState('');
  const [hours, setHours] = useState(168);
  const [maxDownloads, setMaxDownloads] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null); // the new link's address, shown once
  const [links, setLinks] = useState<FileShareLink[]>([]);

  const loadLinks = useCallback(async () => {
    try {
      setLinks((await listShareLinks(token)).filter((l) => l.fileId === fileId && l.status !== 'revoked'));
    } catch {
      /* the list is a convenience */
    }
  }, [token, fileId]);

  useEffect(() => {
    void listMyCircles(token).then((c) => setCircles(c)).catch(() => undefined);
    void loadLinks();
  }, [token, loadLinks]);

  async function run(step: () => Promise<string | void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const done = await step();
      if (done) {
        setNotice(done);
        onDone?.(done);
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const toCommons = () =>
    run(async () => {
      const res = await shareToCommons(fileId, token);
      return res.alreadyThere ? 'Already in Commons.' : 'Shared to Commons. Every PRZMA user can now see it.';
    });

  const toCircle = () =>
    run(async () => {
      if (!circleId) throw new Error('choose a circle');
      await shareToCircle(fileId, circleId, caption, token);
      setCaption('');
      return `Posted in ${circles.find((c) => c.circleId === circleId)?.name ?? 'the circle'}.`;
    });

  const makeLink = () =>
    run(async () => {
      let ref: string | undefined;
      if (audience === 'circle') ref = circleId || undefined;
      if (audience === 'user') {
        const did = normalizeDid(who);
        if (!did) throw new Error('enter a valid username');
        ref = did;
      }
      const days = Number(maxDownloads);
      const made = await createShareLink(fileId, { audience, audienceRef: ref, expiresInHours: hours, maxDownloads: days > 0 ? days : undefined }, token);
      setFresh(shareUrl(made));
      void loadLinks();
      return 'Link created. Copy it now: it will not be shown again.';
    });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice('Copied.');
    } catch {
      setNotice('Select the address and copy it.');
    }
  };

  const tabs: [Way, string][] = [['commons', 'Commons'], ['circle', 'A circle'], ['link', 'Link']];

  return (
    <div className="oli-modal-overlay" onClick={onClose}>
      <div className="oli-modal" role="dialog" aria-label={`Share ${name}`} onClick={(e) => e.stopPropagation()} data-testid="share-file-modal">
        <div className="oli-modal-header">
          <h3 style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>Share “{name}”</h3>
          <button className="oli-modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="oli-modal-body">
          <div className="hub-tabs" role="tablist" style={{ marginBottom: 12 }}>
            {tabs.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={way === id} className={`hub-tab${way === id ? ' active' : ''}`} onClick={() => { setWay(id); setNotice(null); setError(null); }} data-testid={`share-way-${id}`}>
                {label}
              </button>
            ))}
          </div>

          {way === 'commons' && (
            <>
              <p className="oli-hint">Every signed-in PRZMA user will be able to see and download this file. The same file is not uploaded again.</p>
              <button className="oli-btn oli-btn-primary" disabled={busy} onClick={() => void toCommons()} data-testid="share-commons-go">Share to Commons</button>
            </>
          )}

          {way === 'circle' && (
            <>
              <p className="oli-hint">The file is posted in the circle; its members can open it from the chat.</p>
              <select className="oli-input" value={circleId} onChange={(e) => setCircleId(e.target.value)} aria-label="Circle" data-testid="share-circle-select">
                <option value="">Choose a circle…</option>
                {circles.map((c) => <option key={c.circleId} value={c.circleId ?? ''}>{c.name}</option>)}
              </select>
              <input className="oli-input" style={{ marginTop: 8, width: '100%' }} value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Add a message (optional)" aria-label="Message" data-testid="share-caption" />
              <button className="oli-btn oli-btn-primary" style={{ marginTop: 10 }} disabled={busy || !circleId} onClick={() => void toCircle()} data-testid="share-circle-go">Post in circle</button>
            </>
          )}

          {way === 'link' && (
            <>
              <p className="oli-hint">Only signed-in PRZMA users can open the link, and only the people you choose below.</p>
              <label className="oli-hint" htmlFor="share-audience">Who can open it</label>
              <select id="share-audience" className="oli-input" value={audience} onChange={(e) => setAudience(e.target.value as LinkAudience)} data-testid="share-audience">
                <option value="przma_users">Any signed-in PRZMA user</option>
                <option value="circle">Members of one circle</option>
                <option value="user">One person</option>
              </select>
              {audience === 'circle' && (
                <select className="oli-input" style={{ marginTop: 8 }} value={circleId} onChange={(e) => setCircleId(e.target.value)} aria-label="Circle" data-testid="share-link-circle">
                  <option value="">Choose a circle…</option>
                  {circles.map((c) => <option key={c.circleId} value={c.circleId ?? ''}>{c.name}</option>)}
                </select>
              )}
              {audience === 'user' && (
                <input className="oli-input" style={{ marginTop: 8, width: '100%' }} value={who} onChange={(e) => setWho(e.target.value)} placeholder="Username" aria-label="Username" data-testid="share-link-user" />
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <select className="oli-input" value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label="Expires after" data-testid="share-expiry">
                  {EXPIRY.map((o) => <option key={o.hours} value={o.hours}>Expires in {o.label}</option>)}
                </select>
                <input className="oli-input" type="number" min={1} value={maxDownloads} onChange={(e) => setMaxDownloads(e.target.value)} placeholder="Download limit (optional)" aria-label="Download limit" data-testid="share-max" />
              </div>
              <button className="oli-btn oli-btn-primary" style={{ marginTop: 10 }} disabled={busy} onClick={() => void makeLink()} data-testid="share-link-go">Create link</button>

              {fresh && (
                <div style={{ marginTop: 12 }} data-testid="share-fresh">
                  <input className="oli-input" style={{ width: '100%' }} readOnly value={fresh} onFocus={(e) => e.currentTarget.select()} aria-label="Link address" data-testid="share-fresh-url" />
                  <button className="oli-btn oli-btn-sm" style={{ marginTop: 6 }} onClick={() => void copy(fresh)} data-testid="share-copy">Copy link</button>
                </div>
              )}

              {links.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <div className="oli-section-title">Links to this file</div>
                  {links.map((l) => (
                    <div key={l.id} className="oli-member-row" data-testid="share-link-row">
                      <span className="oli-member-info">
                        <span className="oli-member-name">…{l.tokenPrefix}</span>
                        <span className="oli-hint">
                          {l.audience === 'przma_users' ? 'any PRZMA user' : l.audience === 'circle' ? 'a circle' : nameFor(l.audienceRef)}
                          {l.expiresAt ? ` · until ${new Date(l.expiresAt).toLocaleDateString()}` : ''}
                          {l.maxDownloads ? ` · ${l.downloads ?? 0}/${l.maxDownloads} downloads` : ''}
                        </span>
                      </span>
                      <button className="oli-btn oli-btn-sm oli-btn-danger" disabled={busy} onClick={() => void run(async () => { await revokeShareLink(l.id!, token); await loadLinks(); return 'Link switched off.'; })} data-testid="share-link-revoke">Revoke</button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {error && <p className="auth-msg error" role="alert" style={{ marginTop: 10 }}>{error}</p>}
          {notice && <p className="oli-hint" role="status" style={{ marginTop: 10 }} data-testid="share-notice">{notice}</p>}
        </div>
      </div>
    </div>
  );
}
