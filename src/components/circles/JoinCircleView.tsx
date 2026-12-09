'use client';

/**
 * The page an invite link opens (/join/{code}): what the link opens first, then the ordinary join.
 * (Backend: circleInvitePreview, then joinCircle(inviteCode); a circle that needs approval keeps the person waiting.)
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { joinCircle, previewInvite, type CircleInvitePreview } from '@/lib/backend/circles';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export default function JoinCircleView({ code, token }: { code: string; token: string }) {
  const [preview, setPreview] = useState<CircleInvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ status: string; circleId: string } | null>(null);

  useEffect(() => {
    let current = true;
    previewInvite(code, token)
      .then((p) => current && setPreview(p))
      .catch((err) => current && setError(message(err)));
    return () => {
      current = false;
    };
  }, [code, token]);

  async function join() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const res = await joinCircle(code, token, preview.asAudience === true);
      setResult({ status: res.status ?? 'active', circleId: res.circleId ?? preview.circleId ?? '' });
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="oli-content-inner" data-testid="join-circle">
      <div className="oli-screen-head">
        <h1>Join a circle</h1>
        <p>You were invited to a circle on PRZMA</p>
      </div>
      <div style={{ padding: '8px 15px' }}>
        {error && <p className="auth-msg error" role="alert" data-testid="join-error">{error}</p>}
        {!preview && !error && <p className="oli-hint">Opening the invite…</p>}
        {preview && !result && (
          <div className="oli-member-row" style={{ alignItems: 'center' }}>
            <span className="oli-member-info">
              <span className="oli-member-name" data-testid="join-name">{preview.name}</span>
              <span className="oli-hint">
                {preview.ownerName ? `by ${preview.ownerName} · ` : ''}
                {preview.memberCount ?? 0} member{preview.memberCount === 1 ? '' : 's'}
                {preview.joinApprovalRequired ? ' · the owner approves new members' : ''}
                {preview.asAudience ? ' · you can read and react, not post' : ''}
              </span>
            </span>
            <button className="oli-btn oli-btn-primary" onClick={() => void join()} disabled={busy} data-testid="join-go">
              {busy ? 'Joining…' : preview.joinApprovalRequired ? 'Ask to join' : 'Join'}
            </button>
          </div>
        )}
        {result && (
          <div data-testid="join-done">
            <p role="status">{result.status === 'pending' ? 'Request sent. The owner has to approve it; you will be told when you are in.' : 'You joined the circle.'}</p>
            {result.status !== 'pending' && <Link className="oli-btn oli-btn-primary" href={`/circles?circle=${encodeURIComponent(result.circleId)}`}>Open the circle</Link>}
          </div>
        )}
      </div>
    </div>
  );
}
