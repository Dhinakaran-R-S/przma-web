'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/app-shell/AuthContext';
import { fetchProfile, saveProfile, type Profile } from '@/lib/profile-api';
import { useAccess } from '@/lib/app-shell/AccessContext';

export default function AccountRoute() {
  const { session, logout } = useAuth();
  const { access, label: planLabel, displayName: shownName, showDisplayName, refresh: refreshAccess } = useAccess();
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'error'>('loading');
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!session) return;
    fetchProfile(session)
      .then((p) => {
        setProfile(p);
        setDisplayName(p?.display_name ?? '');
        setBio(p?.bio ?? '');
        setStatus('ready');
      })
      .catch((e) => {
        // A real backend error, not "no profile yet" (fetchProfile already
        // returns null for a genuine 404 — this is the OTHER-things-going-
        // wrong case: wrong server URL, network failure, etc.)
        setError(e instanceof Error ? e.message : String(e));
        setStatus('error');
      });
  }, [session]);

  const onSave = async () => {
    if (!session) return;
    setStatus('saving');
    setError(null);
    setJustSaved(false);
    try {
      const attrs = { display_name: displayName, bio };
      showDisplayName(displayName.trim()); // the header changes now, not after the round trip
      await saveProfile(session, attrs);
      // The mutation response only carries `did` (confirmed by reading
      // profile_resolver.ex — create/update return {did: ...}, not the
      // saved fields), so reflect what we just sent rather than re-fetching.
      setProfile((prev) => ({ ...prev, ...attrs }));
      setStatus('ready');
      setJustSaved(true);
      void refreshAccess(); // the name in the header follows at once
    } catch (e) {
      showDisplayName(shownName); // it was not saved: put the old name back
      setError(e instanceof Error ? e.message : String(e));
      setStatus('error');
    }
  };

  return (
    <div className="oli-content-inner">
      <div className="oli-screen-head">
        <h1>Account</h1>
        <p>{session?.nickname}</p>
      </div>
      <div style={{ padding: '16px 15px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <label className="form-label">Username</label>
          <div data-testid="account-username">{session?.nickname}</div>
          <p className="oli-hint">Share this with people so they can find you.</p>
        </div>
        <div>
          <label className="form-label">Email</label>
          <div data-testid="account-email-state">{session?.isVerified ? '✅ Confirmed' : '⚠️ Not confirmed'}</div>
          <p className="oli-hint">Whether your email address has been confirmed with the sign-in service. Nothing in the app depends on it.</p>
        </div>
        {session?.storageTier && (
          <div>
            <label className="form-label">Storage tier</label>
            <div>Tier {session.storageTier}</div>
          </div>
        )}
        {access && (
          <div data-testid="account-plan">
            <label className="form-label">Plan</label>
            <div>
              {planLabel} · {access.status}
              {access.usedPercent != null && <> · storage {Math.round(access.usedPercent)}% used</>}
            </div>
          </div>
        )}
        {!!(profile?.nickname || profile?.email) && (
          <div data-testid="account-identity">
            <label className="form-label">Username</label>
            <div>{String(profile?.nickname ?? session?.nickname ?? '—')}{profile?.email ? ` · ${String(profile.email)}` : ''}</div>
          </div>
        )}

        <hr style={{ margin: '8px 0', border: 'none', borderTop: '1px solid var(--oli-border, #e5e0d4)' }} />

        <div>
          <label className="form-label">Display name</label>
          <p className="oli-hint" style={{ margin: '0 0 4px' }}>
            Shown beside your plan in the header, and to other people in contacts and search. Your username ({session?.nickname}) stays your id.
          </p>
          <input
            className="auth-input"
            value={displayName}
            onChange={(e) => { setDisplayName(e.target.value); setJustSaved(false); }}
            disabled={status === 'loading' || status === 'saving'}
            data-testid="profile-display-name"
          />
        </div>
        <div>
          <label className="form-label">Bio</label>
          <textarea
            className="auth-input"
            value={bio}
            onChange={(e) => { setBio(e.target.value); setJustSaved(false); }}
            disabled={status === 'loading' || status === 'saving'}
            rows={3}
            data-testid="profile-bio"
          />
        </div>

        {error && <div className="auth-msg error">{error}</div>}
        {justSaved && !error && <div className="auth-msg" style={{ color: '#2f7a4f' }}>✓ Saved</div>}
        {status === 'loading' && <p style={{ fontSize: 12, opacity: 0.7 }}>Loading profile…</p>}

        <button
          className="ghost-btn"
          onClick={onSave}
          disabled={status === 'loading' || status === 'saving'}
          data-testid="profile-save"
        >
          {status === 'saving' ? 'Saving…' : profile ? 'Update profile' : 'Create profile'}
        </button>

        <button
          className="ghost-btn danger"
          data-testid="account-logout"
          onClick={async () => {
            await logout();
            router.replace('/');
          }}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}
