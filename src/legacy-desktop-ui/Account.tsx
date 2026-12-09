import { useState, useEffect, useCallback } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { check as checkForUpdate, Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

// ─── Types ────────────────────────────────────────────────────────────────────
export interface AccountInfo {
  did: string;
  username: string;
  display_name?: string;
  email?: string;
  bio?: string;
  is_verified: boolean;
  is_active: boolean;
  is_admin: boolean;
  is_moderator: boolean;
  created_at?: number;
}

interface SessionInfo {
  id: string;
  ip?: string;
  user_agent?: string;
  created_at?: number;
  last_seen_at?: number;
}

interface AccountProps {
  nickname: string;
  did: string;
  onLogout: () => void;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return (window as any).__TAURI__?.core.invoke(cmd, args) ?? Promise.reject(new Error('Tauri unavailable'));
}

function relTime(ts?: number): string {
  if (!ts) return '—';
  const ms = ts > 1e12 ? ts / 1000 : ts * 1000;
  const diff = (Date.now() - ms) / 1000;
  if (diff < 60)   return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function shortDid(did: string): string {
  if (did.length <= 32) return did;
  return did.slice(0, 20) + '…' + did.slice(-10);
}

function deviceLabel(ua?: string): string {
  if (!ua) return 'Unknown device';
  if (/iPhone|iPad/i.test(ua)) return 'iPhone / iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return ua.slice(0, 40);
}

// ─── Copy button ──────────────────────────────────────────────────────────────
function CopyBtn({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <button className="copy-btn" onClick={copy} title="Copy">
      {copied ? '✅' : '📋'}
    </button>
  );
}

// ─── Main Account component ───────────────────────────────────────────────────
export default function Account({ nickname, did, onLogout }: AccountProps) {
  const [info, setInfo]         = useState<AccountInfo | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loadingInfo, setLoadingInfo]     = useState(false);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revoking, setRevoking]     = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutAll, setLogoutAll]   = useState(false);
  const [error, setError]           = useState('');
  const [toast, setToast]           = useState('');

  // ── App version / self-update ──
  // Mirrors App.tsx's background check (on login + hourly) but on-demand —
  // useful during active testing where waiting up to an hour to confirm the
  // update pipeline actually works isn't practical, and it doubles as a
  // simple way to see what build you're actually running.
  const [appVersion, setAppVersion] = useState('');
  const [updateState, setUpdateState] = useState<'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error'>('idle');
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [updateError, setUpdateError] = useState('');

  useEffect(() => { getVersion().then(setAppVersion).catch(() => {}); }, []);

  const runUpdateCheck = async () => {
    setUpdateState('checking');
    setUpdateError('');
    try {
      const update = await checkForUpdate();
      if (update) {
        setPendingUpdate(update);
        setUpdateState('available');
      } else {
        setUpdateState('up-to-date');
        setTimeout(() => setUpdateState('idle'), 3000);
      }
    } catch (e) {
      setUpdateError(String(e));
      setUpdateState('error');
    }
  };

  const installUpdate = async () => {
    if (!pendingUpdate) return;
    setUpdateState('downloading');
    try {
      await pendingUpdate.downloadAndInstall();
      setUpdateState('ready');
    } catch (e) {
      setUpdateError(String(e));
      setUpdateState('error');
    }
  };

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3000);
  };

  const loadInfo = useCallback(async () => {
    setLoadingInfo(true);
    try {
      const acc = await invoke<AccountInfo>('auth_get_account');
      setInfo(acc);
    } catch {
      // non-fatal — account info enrichment is optional
    } finally {
      setLoadingInfo(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await invoke<SessionInfo[]>('auth_list_sessions');
      setSessions(list ?? []);
    } catch {
      setSessions([]);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    loadInfo();
    loadSessions();
  }, [loadInfo, loadSessions]);

  const revokeSession = async (id: string) => {
    setRevoking(id);
    try {
      await invoke('auth_revoke_session', { sessionId: id });
      setSessions(s => s.filter(x => x.id !== id));
      showToast('Session revoked');
    } catch (err: unknown) {
      setError((err as Error)?.message ?? 'Failed to revoke session');
    } finally {
      setRevoking(null);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await invoke('auth_logout');
    } catch { /* best-effort */ }
    onLogout();
  };

  const handleLogoutAll = async () => {
    if (!window.confirm('Sign out from all devices?')) return;
    setLogoutAll(true);
    try {
      await invoke('auth_revoke_all_sessions');
    } catch { /* best-effort */ }
    onLogout();
  };

  const displayName = info?.display_name || info?.username || nickname;
  const memberSince = info?.created_at ? relTime(info.created_at) : '—';

  return (
    <div className="account-wrap">

      {/* ── Profile card ── */}
      <div className="acct-card">
        <div className="acct-avatar">
          {displayName.slice(0, 1).toUpperCase()}
        </div>
        <div className="acct-meta">
          <div className="acct-name">
            {loadingInfo ? <span className="skeleton-text" /> : displayName}
            {info?.is_verified && <span className="verified-badge" title="Verified">✓</span>}
            {info?.is_admin && <span className="role-badge admin">Admin</span>}
            {info?.is_moderator && <span className="role-badge mod">Mod</span>}
          </div>
          {info?.email && <div className="acct-email">{info.email}</div>}
          <div className="acct-did-row">
            <span className="acct-did">{shortDid(did)}</span>
            <CopyBtn text={did} />
          </div>
          {info?.bio && <div className="acct-bio">{info.bio}</div>}
        </div>
      </div>

      {/* ── Stats strip ── */}
      <div className="acct-stats">
        <div className="acct-stat">
          <span className="acct-stat-label">Member since</span>
          <span className="acct-stat-value">{loadingInfo ? '—' : memberSince}</span>
        </div>
        <div className="acct-stat">
          <span className="acct-stat-label">Status</span>
          <span className="acct-stat-value" style={{ color: info?.is_active !== false ? 'var(--green)' : 'var(--red)' }}>
            {info?.is_active !== false ? 'Active' : 'Disabled'}
          </span>
        </div>
        <div className="acct-stat">
          <span className="acct-stat-label">Active sessions</span>
          <span className="acct-stat-value">{loadingSessions ? '—' : sessions.length}</span>
        </div>
      </div>

      {/* ── App version / updates ── */}
      <div className="acct-section">
        <div className="acct-section-head">
          <span className="acct-section-title">App version</span>
        </div>
        <div className="acct-update-row">
          <span className="acct-update-version">v{appVersion || '—'}</span>

          {updateState === 'idle' && (
            <button className="ghost-btn" onClick={runUpdateCheck}>🔄 Check for updates</button>
          )}
          {updateState === 'checking' && (
            <span className="acct-update-status"><span className="spinner" /> Checking…</span>
          )}
          {updateState === 'up-to-date' && (
            <span className="acct-update-status" style={{ color: 'var(--green)' }}>✅ You're up to date</span>
          )}
          {updateState === 'available' && pendingUpdate && (
            <button className="ghost-btn" onClick={installUpdate}>⬇️ Install v{pendingUpdate.version}</button>
          )}
          {updateState === 'downloading' && (
            <span className="acct-update-status"><span className="spinner" /> Downloading update…</span>
          )}
          {updateState === 'ready' && (
            <button className="acct-logout-btn" onClick={() => relaunch()}>🔁 Restart to finish updating</button>
          )}
          {updateState === 'error' && (
            <span className="acct-update-status" style={{ color: 'var(--red)' }}>
              Update check failed: {updateError}
            </span>
          )}
        </div>
      </div>

      {/* ── Error banner ── */}
      {error && (
        <div className="acct-error">
          {error}
          <button onClick={() => setError('')} className="acct-error-close">✕</button>
        </div>
      )}

      {/* ── Sessions ── */}
      <div className="acct-section">
        <div className="acct-section-head">
          <span className="acct-section-title">Active sessions</span>
          <button className="ghost-btn" onClick={loadSessions} disabled={loadingSessions}>
            {loadingSessions ? '⏳' : '🔄'} Refresh
          </button>
        </div>

        {loadingSessions && sessions.length === 0 ? (
          <div className="sessions-loading">
            <div className="spinner" /> Loading sessions…
          </div>
        ) : sessions.length === 0 ? (
          <div className="sessions-empty">No active sessions found</div>
        ) : (
          <div className="sessions-list">
            {sessions.map(s => (
              <div key={s.id} className="session-item">
                <div className="session-icon">
                  {/mobile|android|iphone/i.test(s.user_agent ?? '') ? '📱' : '🖥️'}
                </div>
                <div className="session-info">
                  <div className="session-device">{deviceLabel(s.user_agent)}</div>
                  <div className="session-meta">
                    {s.ip && <span className="session-ip">{s.ip}</span>}
                    {s.last_seen_at && (
                      <span className="session-time">Last seen {relTime(s.last_seen_at)}</span>
                    )}
                    {s.created_at && !s.last_seen_at && (
                      <span className="session-time">Started {relTime(s.created_at)}</span>
                    )}
                  </div>
                  <div className="session-id-row">
                    <span className="session-id">{s.id.slice(0, 24)}…</span>
                    <CopyBtn text={s.id} />
                  </div>
                </div>
                <button
                  className="revoke-btn"
                  onClick={() => revokeSession(s.id)}
                  disabled={revoking === s.id}
                  title="Revoke this session"
                >
                  {revoking === s.id ? '⏳' : '✕'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Actions ── */}
      <div className="acct-actions">
        <button
          className="acct-logout-btn"
          onClick={handleLogout}
          disabled={loggingOut || logoutAll}
        >
          {loggingOut ? <span className="btn-spinner" /> : '🚪'}
          {loggingOut ? 'Signing out…' : 'Sign out'}
        </button>
        <button
          className="acct-logout-all-btn"
          onClick={handleLogoutAll}
          disabled={loggingOut || logoutAll}
        >
          {logoutAll ? <span className="btn-spinner" /> : '⚠️'}
          {logoutAll ? 'Signing out everywhere…' : 'Sign out all devices'}
        </button>
      </div>

      {/* ── Toast ── */}
      {toast && <div className="acct-toast">{toast}</div>}
    </div>
  );
}
