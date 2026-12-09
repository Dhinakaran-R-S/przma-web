import { useState, useEffect, useCallback, useRef, DragEvent } from 'react';
import type { Channel } from 'phoenix';
import type { Activity } from './Messages';
import Icon from './mobile/Icon';
import { getSocket, joinCircleChannel, Presence } from './mobile/socket';

function circleName(c: CircleSummary): string {
  return c.name || c.circle_name || c.title || `Circle ${c.circle_id.slice(0, 8)}`;
}

function initialsOf(text: string): string {
  const t = (text || '').trim();
  if (!t) return '?';
  const parts = t.split(/[\s_\-.]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return t.slice(0, 2).toUpperCase();
}

function roleClass(role?: string): string {
  const r = (role || '').toLowerCase();
  if (r === 'owner' || r === 'admin' || r === 'restricted' || r === 'audience') return r;
  return '';
}

// ─── Types ───────────────────────────────────────────────────────────────────
export interface CircleSummary {
  circle_id: string;
  name: string;
  owner_did?: string;
  role?: string;
  join_approval_required?: boolean;
  max_members?: number;
  member_count?: number;
  invite_code?: string;
  invite_link?: string;
  [key: string]: any;
}

export interface CircleMember {
  did: string;
  role: string;
  status?: string;
  [key: string]: any;
}

export interface CircleDeepLink {
  circleId: string;
  tab?: 'files' | 'chat' | 'members' | 'pending';
}

interface CirclesProps {
  userDid?: string;
  authToken?: string;
  deepLink?: CircleDeepLink | null;
  onDeepLinkHandled?: () => void;
}

function shortenDid(did: string): string {
  if (!did) return '?';
  return did.replace('did:web:', '').substring(0, 24);
}

// There's no per-DID nickname lookup exposed to the client, so derive a
// readable name straight from the DID itself rather than showing raw IDs
// (or "?" when it's missing) in the members/pending lists.
function memberDisplayName(did: string): string {
  if (!did) return 'Unknown member';
  const przma = did.match(/^did:przma:(.+)$/);
  if (przma) return przma[1];
  const web = did.match(/^did:web:([^.]+)/);
  if (web) return web[1];
  return did.length > 28 ? did.substring(0, 28) + '…' : did;
}

function formatTimeMicros(micros: number): string {
  const ms = micros / 1000;
  const date = new Date(ms);
  const now = Date.now();
  const diffSecs = Math.floor((now - date.getTime()) / 1000);
  if (diffSecs < 60) return 'now';
  if (diffSecs < 3600) return `${Math.floor(diffSecs / 60)}m ago`;
  if (diffSecs < 86400) return `${Math.floor(diffSecs / 3600)}h ago`;
  if (diffSecs < 604800) return `${Math.floor(diffSecs / 86400)}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function messageText(a: Activity): string {
  try {
    const raw = (a as any).raw_json ? JSON.parse((a as any).raw_json) : null;
    if (raw?.content) return raw.content as string;
  } catch {
    // fall through
  }
  return a.object_name || '(message)';
}

// `notify_join` (CircleSync) publishes "Joined"/"JoinRequest" activities into
// the same space as real chat messages (space: "circle:<id>"), so they come
// back from list_circle_messages mixed in with actual Message activities.
// Without this, they'd render as garbled chat bubbles ("(message)" from a
// stranger) instead of being recognized as system events. Returns null for
// anything that's a real chat message (activity_type === "Message").
function describeActivityEvent(a: Activity): string | null {
  if (!a.activity_type || a.activity_type === 'Message') return null;
  let who = a.actor;
  try {
    const raw = (a as any).raw_json ? JSON.parse((a as any).raw_json) : null;
    if (raw?.member_did) who = raw.member_did;
  } catch {
    // fall through — use a.actor
  }
  const name = memberDisplayName(who);
  switch (a.activity_type) {
    case 'Joined': return `${name} joined the circle`;
    case 'JoinRequest': return `${name} requested to join`;
    default: return `${name} — ${a.activity_type}`;
  }
}

interface FileRecord {
  id: string;
  name: string;
  size_bytes: number;
  mime_type?: string;
  created_at?: string;
  content_cas?: string;
}

function getFileIcon(name: string, mime?: string): string {
  if (mime?.startsWith('image/')) return '🖼️';
  if (mime?.startsWith('video/')) return '🎬';
  if (mime?.startsWith('audio/')) return '🎵';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const extMap: Record<string, string> = {
    pdf: '📕', doc: '📄', docx: '📄', xls: '📊', xlsx: '📊', ppt: '📑', pptx: '📑',
    png: '🖼️', jpg: '🖼️', jpeg: '🖼️', gif: '🖼️', svg: '🖼️', webp: '🖼️',
    mp4: '🎬', mov: '🎬', avi: '🎬', mkv: '🎬',
    mp3: '🎵', wav: '🎵', flac: '🎵', ogg: '🎵',
    zip: '📦', rar: '📦', '7z': '📦', tar: '📦', gz: '📦',
    md: '📝', txt: '📝',
  };
  return extMap[ext] || '📄';
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatDate(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch { return ''; }
}

function basenameOf(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

function findInviteCode(circle: CircleSummary): string | null {
  return circle.invite_code || null;
}

// Backend field name for a member row's identifier isn't pinned down —
// `did` is our best guess but fall back to common alternates rather than
// silently sending `undefined` (which Tauri's invoke serializes away,
// producing a confusing "missing required key" error).
function memberDidOf(m: CircleMember): string {
  return m.did || m.member_did || m.actor || '';
}

// The backend mirrors each member's roster row into their OWN vault keyed by
// "circle_id:owner_did" (see CircleSync.mirror_to_member) instead of by the
// member's own did — so when ownership changes (a transfer, or any mute that
// happened under a since-changed owner), the OLD owner_did-keyed row is
// orphaned rather than overwritten, and a fresh one gets written under the
// NEW key. The API then returns both: the same person twice, one row stale.
// Dedupe by did here, keeping whichever row was updated most recently, so a
// backend-side data issue doesn't show up as a phantom duplicate member.
function dedupeMembersByDid(rows: CircleMember[]): CircleMember[] {
  const byDid = new Map<string, CircleMember>();
  for (const m of rows) {
    const did = memberDidOf(m);
    if (!did) continue;
    const existing = byDid.get(did);
    if (!existing || (m.updated_at || 0) > (existing.updated_at || 0)) {
      byDid.set(did, m);
    }
  }
  return Array.from(byDid.values());
}

// ═════════════════════════════════════════════════════════════════════════════
// CIRCLES — group membership + chat, backed by /api/v1/circles/*
// ═════════════════════════════════════════════════════════════════════════════

export default function Circles({ userDid, authToken, deepLink, onDeepLinkHandled }: CirclesProps) {
  const [circles, setCircles] = useState<CircleSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<CircleSummary | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('files');
  // Bumped every time a deep link is consumed so CircleDetail remounts (and
  // re-applies its initial tab) even when re-opening the SAME circle that's
  // already selected — otherwise a second notification for a circle you're
  // already viewing wouldn't be able to force the tab switch.
  const [detailKeySuffix, setDetailKeySuffix] = useState(0);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [showJoin, setShowJoin] = useState(false);

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const ROLE_RANK: Record<string, number> = { owner: 3, admin: 2, member: 1, restricted: 0 };

  // `mine` can return more than one row per circle_id for the owner (e.g. a
  // circles-table row alongside a circle_members-table self-row) — collapse
  // to one entry, keeping whichever row has the highest-privilege role.
  const dedupeByCircleId = (list: CircleSummary[]): CircleSummary[] => {
    const byId = new Map<string, CircleSummary>();
    for (const c of list) {
      const existing = byId.get(c.circle_id);
      if (!existing || (ROLE_RANK[c.role || ''] ?? -1) > (ROLE_RANK[existing.role || ''] ?? -1)) {
        byId.set(c.circle_id, c);
      }
    }
    return Array.from(byId.values());
  };

  // Sticky client-side exclude list for circles this user just left/was
  // removed from/deleted. Needed because of a backend data bug: CircleSync
  // mirrors each member's roster row into their OWN vault keyed by
  // "circle_id:owner_did" instead of "circle_id:member_did" (see
  // mirror_to_member), so a circle touched under more than one owner_did
  // (an ownership transfer, or a mute that happened before one) can leave
  // BEHIND a stale duplicate row that leave_circle never updates. list_my_circles
  // then returns that orphaned row as if it were still an active membership —
  // the circle resurrects moments after leaving, on the very next background
  // poll. Persisted so it survives a reload; cleared if the user rejoins.
  const LEFT_CIRCLES_KEY = 'przma_left_circle_ids';
  const [leftCircleIds, setLeftCircleIds] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(LEFT_CIRCLES_KEY);
      return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch { return new Set(); }
  });
  const markLeft = useCallback((circleId: string) => {
    setLeftCircleIds(prev => {
      const next = new Set(prev).add(circleId);
      try { localStorage.setItem(LEFT_CIRCLES_KEY, JSON.stringify(Array.from(next))); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const unmarkLeft = useCallback((circleId: string) => {
    setLeftCircleIds(prev => {
      if (!prev.has(circleId)) return prev;
      const next = new Set(prev);
      next.delete(circleId);
      try { localStorage.setItem(LEFT_CIRCLES_KEY, JSON.stringify(Array.from(next))); } catch { /* ignore */ }
      return next;
    });
  }, []);

  // `silent` (used by the background poll) skips the loading indicator so the
  // Refresh button doesn't flicker every cycle.
  const loadCircles = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('list_my_circles');
      const list: CircleSummary[] = dedupeByCircleId(result?.circles || [])
        .filter(c => !leftCircleIds.has(c.circle_id));

      // `mine` returns a lean row (circle_id, role, member_count, ...) — no
      // "name" field at all (that only lives on the separate circles-table
      // row from `show`). Deliberately NOT rendering this lean list before
      // hydrating — it used to show `circleName()`'s id-derived fallback
      // ("Circle xxxxxxxx") for a moment before the real name arrived, which
      // just reads as a raw id flashing on screen. The `loading` spinner
      // already covers this gap. `show` is authoritative on existence: a 404
      // means the circle is gone (e.g. just deleted), so drop it.
      const hydrated = (await Promise.all(list.map(async c => {
        try {
          // @ts-ignore
          const full = await window.__TAURI__?.core.invoke('get_circle', { circleId: c.circle_id });
          return full ? { ...c, ...full } : c;
        } catch (e) {
          if (String(e).includes('404')) return null;
          return c;
        }
      }))).filter((c): c is CircleSummary => c !== null);
      setCircles(hydrated);
    } catch (e) {
      if (!silent) showToast(`Failed to load circles: ${e}`, 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [leftCircleIds]);

  // Load on mount and poll while the Circles view is open, so changes made by
  // others (e.g. the owner deleting a circle, whose `show` then 404s and drops
  // it) show up without the member having to hit Refresh manually.
  useEffect(() => {
    loadCircles();
    const interval = setInterval(() => loadCircles(true), 10000);
    return () => clearInterval(interval);
  }, [loadCircles]);

  // Keep the selected circle's summary fresh (member_count, role, ...) as the
  // list reloads. Merge rather than replace — `mine` may omit fields (e.g.
  // invite code) that only `create`/`show` return. If the selected circle is
  // no longer in the list at all (deleted/removed), clear the detail panel so
  // it doesn't keep showing a circle that's gone.
  useEffect(() => {
    if (!selected) return;
    const fresh = circles.find(c => c.circle_id === selected.circle_id);
    if (fresh) setSelected(prev => prev ? { ...prev, ...fresh } : fresh);
    else setSelected(null);
  }, [circles]); // eslint-disable-line react-hooks/exhaustive-deps

  const createCircle = async (name: string, joinApprovalRequired: boolean, maxMembers: number | null) => {
    try {
      // @ts-ignore
      const circle = await window.__TAURI__?.core.invoke('create_circle', {
        name,
        joinApprovalRequired,
        maxMembers,
      });
      showToast(`✅ Created circle "${name}"`, 'success');
      setShowCreate(false);
      await loadCircles();
      if (circle?.circle_id) {
        setSelected(circle);
      }
    } catch (e) {
      showToast(`Failed to create circle: ${e}`, 'error');
    }
  };

  // Jump straight to a circle (and one of its tabs) when App-level activity
  // notifications route here — e.g. a JoinRequest toast for a circle you
  // weren't already looking at. Only consumed once `circles` has loaded so
  // the target circle can actually be found.
  useEffect(() => {
    if (!deepLink) return;
    const target = circles.find(c => c.circle_id === deepLink.circleId);
    if (!target) return; // not loaded yet — retry once `circles` updates
    setSelected(target);
    setDetailTab(deepLink.tab || 'files');
    setDetailKeySuffix(n => n + 1);
    onDeepLinkHandled?.();
  }, [deepLink, circles, onDeepLinkHandled]);

  const joinCircle = async (inviteCode: string) => {
    try {
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('join_circle', { inviteCode: inviteCode.trim() });
      // join_circle returns {status: "active"|"pending", ...} — a circle with
      // join_approval_required only queues a request until an owner/admin
      // approves it, so "Joined" would be a false claim of membership.
      if (result?.status === 'pending') {
        showToast('Join request sent — waiting for approval', 'success');
      } else {
        showToast('✅ Joined circle', 'success');
      }
      if (result?.circle_id) unmarkLeft(result.circle_id);
      setShowJoin(false);
      await loadCircles();
    } catch (e) {
      showToast(`Failed to join: ${e}`, 'error');
    }
  };

  return (
    <div className="oli-circles">
      {/* ── Circle list ─────────────────────────────────────────────────── */}
      <div className="oli-circles-list">
        <div className="oli-circles-list-actions">
          <button className="oli-btn oli-btn-primary" onClick={() => setShowCreate(true)}>
            <Icon name="plus" size={15} /> Create
          </button>
          <button className="oli-btn" onClick={() => setShowJoin(true)}>
            <Icon name="link" size={15} /> Join
          </button>
        </div>
        <button className="oli-btn oli-btn-sm" onClick={() => loadCircles()} disabled={loading} style={{ alignSelf: 'flex-start' }}>
          <Icon name="refresh" size={13} /> {loading ? 'Refreshing…' : 'Refresh'}
        </button>

        {circles.length === 0 && !loading ? (
          <div className="oli-circle-empty">
            <span className="oli-empty-badge"><Icon name="users" size={26} /></span>
            <h3>No circles yet</h3>
            <p>Create one or join with an invite code</p>
          </div>
        ) : (
          <div className="oli-circle-scroll">
            {circles.map(c => (
              <button
                key={c.circle_id}
                onClick={() => { setSelected(c); setDetailTab('files'); }}
                className={`oli-circle-card${selected?.circle_id === c.circle_id ? ' active' : ''}`}
              >
                <span className="oli-circle-avatar">{initialsOf(circleName(c))}</span>
                <span className="oli-circle-card-body">
                  <span className="oli-circle-card-name">{circleName(c)}</span>
                  <span className="oli-circle-card-meta">
                    {c.role && <span className={`oli-role-pill ${roleClass(c.role)}`}>{c.role}</span>}
                    {c.member_count != null && <span>{c.member_count} member{c.member_count === 1 ? '' : 's'}</span>}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ── Circle detail ───────────────────────────────────────────────── */}
      <div className="oli-circles-detail">
        {selected ? (
          <CircleDetail
            key={`${selected.circle_id}-${detailKeySuffix}`}
            circle={selected}
            userDid={userDid}
            authToken={authToken}
            initialTab={detailTab}
            onDeleted={(circleId) => {
              // Drop it from the list immediately for a snappy response, then
              // reload from the backend (whose `show` 404 confirms removal).
              // Also sticky-exclude it (see markLeft) — a stale duplicate
              // roster row left behind by the mirror_to_member bug can make
              // list_my_circles keep returning this circle as if still
              // active even right after leaving/being removed/it being
              // deleted, otherwise resurrecting it on the very next poll.
              markLeft(circleId);
              setCircles(prev => prev.filter(c => c.circle_id !== circleId));
              setSelected(null);
              loadCircles();
            }}
            onNeedsRefresh={() => loadCircles()}
            onToast={showToast}
          />
        ) : (
          <div className="oli-circle-empty" style={{ flex: 1 }}>
            <span className="oli-empty-badge"><Icon name="comments" size={26} /></span>
            <h3>Select a circle</h3>
            <p>Pick a circle on the left, or create / join one</p>
          </div>
        )}
      </div>

      {/* ── Create Modal ────────────────────────────────────────────────── */}
      {showCreate && (
        <CreateCircleModal onClose={() => setShowCreate(false)} onCreate={createCircle} />
      )}

      {/* ── Join Modal ──────────────────────────────────────────────────── */}
      {showJoin && (
        <JoinCircleModal onClose={() => setShowJoin(false)} onJoin={joinCircle} />
      )}

      {/* ── Toast ───────────────────────────────────────────────────────── */}
      {toast && <div className={`toast ${toast.type}`}>{toast.msg}</div>}
    </div>
  );
}

// ─── Create Circle Modal ───────────────────────────────────────────────────────

function CreateCircleModal({ onClose, onCreate }: {
  onClose: () => void;
  onCreate: (name: string, joinApprovalRequired: boolean, maxMembers: number | null) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [joinApprovalRequired, setJoinApprovalRequired] = useState(false);
  const [maxMembers, setMaxMembers] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const max = maxMembers.trim() ? parseInt(maxMembers, 10) : null;
      await onCreate(name.trim(), joinApprovalRequired, Number.isFinite(max) ? max : null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="oli-modal-overlay" onClick={onClose}>
      <div className="oli-modal" onClick={e => e.stopPropagation()}>
        <div className="oli-modal-header">
          <h3>Create Circle</h3>
          <button className="oli-modal-close" onClick={onClose}><Icon name="x" size={18} /></button>
        </div>
        <div className="oli-modal-body">
          <div className="oli-field">
            <label className="oli-field-label">Circle name</label>
            <input
              className="oli-input"
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="e.g. Family, Dev Team"
              autoFocus
            />
          </div>
          <div className="oli-field">
            <label className="oli-check-row">
              <input
                type="checkbox"
                checked={joinApprovalRequired}
                onChange={e => setJoinApprovalRequired(e.target.checked)}
              />
              Require approval to join
            </label>
          </div>
          <div className="oli-field">
            <label className="oli-field-label">Max members (optional)</label>
            <input
              className="oli-input"
              type="number"
              min={1}
              value={maxMembers}
              onChange={e => setMaxMembers(e.target.value)}
              placeholder="Unlimited"
            />
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 4 }}>
            <button onClick={onClose} className="oli-btn" disabled={busy}>Cancel</button>
            <button onClick={submit} className="oli-btn oli-btn-primary" disabled={busy || !name.trim()}>
              <Icon name="plus" size={15} /> {busy ? 'Creating…' : 'Create Circle'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Join Circle Modal ─────────────────────────────────────────────────────────

function JoinCircleModal({ onClose, onJoin }: {
  onClose: () => void;
  onJoin: (inviteCode: string) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!code.trim()) return;
    setBusy(true);
    try {
      await onJoin(code);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="oli-modal-overlay" onClick={onClose}>
      <div className="oli-modal" onClick={e => e.stopPropagation()}>
        <div className="oli-modal-header">
          <h3>Join Circle</h3>
          <button className="oli-modal-close" onClick={onClose}><Icon name="x" size={18} /></button>
        </div>
        <div className="oli-modal-body">
          <div className="oli-field">
            <label className="oli-field-label">Invite code</label>
            <input
              className="oli-input"
              type="text"
              value={code}
              onChange={e => setCode(e.target.value)}
              placeholder="Paste invite code"
              autoFocus
            />
            <p className="oli-hint">Ask a circle owner for their invite code.</p>
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 4 }}>
            <button onClick={onClose} className="oli-btn" disabled={busy}>Cancel</button>
            <button onClick={submit} className="oli-btn oli-btn-primary" disabled={busy || !code.trim()}>
              <Icon name="link" size={15} /> {busy ? 'Joining…' : 'Join Circle'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Circle Detail (members / pending / chat) ──────────────────────────────────

type DetailTab = 'files' | 'chat' | 'members' | 'pending';

function CircleDetail({ circle, userDid, authToken, initialTab, onDeleted, onNeedsRefresh, onToast }: {
  circle: CircleSummary;
  userDid?: string;
  authToken?: string;
  initialTab?: DetailTab;
  onDeleted: (circleId: string) => void;
  onNeedsRefresh: () => void;
  onToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [tab, setTab] = useState<DetailTab>(initialTab || 'files');
  const [deleting, setDeleting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [channel, setChannel] = useState<Channel | null>(null);
  const isOwnerOrAdmin = circle.role === 'owner' || circle.role === 'admin';
  const inviteCode = findInviteCode(circle);
  const name = circleName(circle);

  const TAB_ICONS: Record<DetailTab, 'folder' | 'comments' | 'users' | 'clock'> = {
    files: 'folder', chat: 'comments', members: 'users', pending: 'clock',
  };

  // Owns the live "circle:<id>" channel for the whole detail view (not just
  // the Chat tab) — circle-level events like circle_deleted/member_left/
  // ownership_transferred can happen while the user is on any tab, and the
  // announcement specifically calls for kicking the user out of a deleted
  // circle's thread regardless of which tab they're looking at. Chat and
  // Members consume this same channel via props for their own message/
  // pin/roster events rather than each opening their own connection.
  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;

    (async () => {
      try {
        const socket = await getSocket(authToken);
        if (cancelled) return;
        const ch = joinCircleChannel(socket, circle.circle_id, (reason) => {
          if (cancelled) return;
          console.warn('Circle channel join rejected:', reason);
        });
        if (cancelled) { ch.leave(); return; }
        setChannel(ch);
      } catch (e) {
        console.warn('Circle channel connect failed, falling back to polling:', e);
      }
    })();

    return () => {
      cancelled = true;
      setChannel(prev => { prev?.leave(); return null; });
    };
  }, [circle.circle_id, authToken]);

  // Presence lives here (not in CircleChat) so both the Chat header ("N
  // online") and the Members list (per-row green dot) can show it — one
  // Presence instance per channel, shared down via props.
  const [onlineDids, setOnlineDids] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!channel) { setOnlineDids(new Set()); return; }
    const presence = new Presence(channel);
    presence.onSync(() => {
      setOnlineDids(new Set(presence.list((did: string) => did)));
    });
    return () => setOnlineDids(new Set());
  }, [channel]);

  useEffect(() => {
    if (!channel) return;

    const onCircleDeleted = () => {
      onToast('This circle was deleted', 'error');
      onDeleted(circle.circle_id);
    };
    const onMemberLeft = (payload: { member_did?: string }) => {
      if (payload?.member_did) onToast(`${memberDisplayName(payload.member_did)} left the circle`, 'success');
      onNeedsRefresh();
    };
    const onOwnershipTransferred = (payload: { new_owner_did?: string }) => {
      if (payload?.new_owner_did === userDid) {
        onToast('You are now the owner of this circle', 'success');
      } else if (payload?.new_owner_did) {
        onToast(`${memberDisplayName(payload.new_owner_did)} is now the owner`, 'success');
      }
      onNeedsRefresh();
    };
    // member_joined/join_requested/member_removed/member_muted — CircleSync
    // now broadcasts all four (join_circle, approve_member, deny_member/
    // remove_member, mute_member) with the exact payload shape these were
    // built against, alongside the already-live send_message/delete_message/
    // circle_deleted/member_left/ownership_transferred/pin/unpin.
    const onMemberJoined = (payload: { member_did?: string }) => {
      if (payload?.member_did) onToast(`${memberDisplayName(payload.member_did)} joined the circle`, 'success');
      onNeedsRefresh();
    };
    const onJoinRequested = (payload: { member_did?: string }) => {
      if (isOwnerOrAdmin && payload?.member_did) {
        onToast(`${memberDisplayName(payload.member_did)} requested to join`, 'success');
      }
      onNeedsRefresh();
    };
    const onMemberRemoved = (payload: { member_did?: string }) => {
      if (payload?.member_did === userDid) {
        onToast('You were removed from this circle', 'error');
        onDeleted(circle.circle_id);
        return;
      }
      if (payload?.member_did) onToast(`${memberDisplayName(payload.member_did)} was removed`, 'error');
      onNeedsRefresh();
    };
    const onMemberMuted = (payload: { member_did?: string }) => {
      if (payload?.member_did === userDid) {
        onToast('You were muted in this circle', 'error');
      }
      onNeedsRefresh();
    };

    // Capture the ref `on` returns and pass it back to `off` — without a ref,
    // `channel.off(event)` removes EVERY listener for that event on the
    // shared channel, including CircleMembers'/CircleChat's own listeners
    // for the same event names (see below in this file).
    const refCircleDeleted = channel.on('circle_deleted', onCircleDeleted);
    const refMemberLeft = channel.on('member_left', onMemberLeft);
    const refOwnershipTransferred = channel.on('ownership_transferred', onOwnershipTransferred);
    const refMemberJoined = channel.on('member_joined', onMemberJoined);
    const refJoinRequested = channel.on('join_requested', onJoinRequested);
    const refMemberRemoved = channel.on('member_removed', onMemberRemoved);
    const refMemberMuted = channel.on('member_muted', onMemberMuted);

    return () => {
      channel.off('circle_deleted', refCircleDeleted);
      channel.off('member_left', refMemberLeft);
      channel.off('ownership_transferred', refOwnershipTransferred);
      channel.off('member_joined', refMemberJoined);
      channel.off('join_requested', refJoinRequested);
      channel.off('member_removed', refMemberRemoved);
      channel.off('member_muted', refMemberMuted);
    };
  }, [channel, circle.circle_id, userDid, isOwnerOrAdmin, onDeleted, onNeedsRefresh, onToast]);

  const deleteCircle = async () => {
    if (!window.confirm(`Delete circle "${name}"? This cannot be undone.`)) return;
    setDeleting(true);
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('delete_circle', { circleId: circle.circle_id });
      onToast('Circle deleted', 'success');
      onDeleted(circle.circle_id);
    } catch (e) {
      onToast(`Delete failed: ${e}`, 'error');
    } finally {
      setDeleting(false);
    }
  };

  const leaveCircle = async () => {
    if (!window.confirm(`Leave "${name}"?`)) return;
    setLeaving(true);
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('leave_circle', { circleId: circle.circle_id });
      onToast('You left the circle', 'success');
      onDeleted(circle.circle_id);
    } catch (e) {
      onToast(`Leave failed: ${e}`, 'error');
    } finally {
      setLeaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="oli-detail-header">
        <div style={{ minWidth: 0 }}>
          <div className="oli-detail-title-row">
            <span className="oli-detail-avatar">{initialsOf(name)}</span>
            <div style={{ minWidth: 0 }}>
              <h2 className="oli-detail-title">{name}</h2>
              <div className="oli-detail-sub">
                {circle.role && <span className={`oli-role-pill ${roleClass(circle.role)}`}>{circle.role}</span>}
                {circle.member_count != null && <span style={{ marginLeft: 8 }}>{circle.member_count} member{circle.member_count === 1 ? '' : 's'}</span>}
              </div>
            </div>
          </div>
          {inviteCode && (
            <div className="oli-invite-row">
              <span className="oli-invite-label">Invite</span>
              <button className="oli-btn oli-btn-sm" onClick={() => { navigator.clipboard.writeText(inviteCode); onToast('Invite code copied', 'success'); }}>
                <Icon name="copy" size={13} /> Copy code
              </button>
              {circle.invite_link && (
                <button className="oli-btn oli-btn-sm" title="Copy invite link" onClick={() => { navigator.clipboard.writeText(circle.invite_link!); onToast('Invite link copied', 'success'); }}>
                  <Icon name="link" size={13} /> Copy link
                </button>
              )}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', flexShrink: 0 }}>
          <div className="oli-detail-tabs">
            {(['files', 'chat', 'members', 'pending'] as DetailTab[]).map(t => (
              (t !== 'pending' || isOwnerOrAdmin) && (
                <button key={t} onClick={() => setTab(t)} className={`oli-detail-tab${tab === t ? ' active' : ''}`}>
                  <Icon name={TAB_ICONS[t]} size={14} />
                  <span>{t.charAt(0).toUpperCase() + t.slice(1)}</span>
                </button>
              )
            ))}
          </div>
          {circle.role === 'owner' ? (
            <>
              <button className="oli-btn oli-btn-icon" title="Transfer ownership" onClick={() => setShowTransfer(true)}>
                <Icon name="crown" size={15} />
              </button>
              <button className="oli-btn oli-btn-danger oli-btn-icon" title="Delete circle" disabled={deleting} onClick={deleteCircle}>
                <Icon name="trash" size={15} />
              </button>
            </>
          ) : (
            <button className="oli-btn oli-btn-danger oli-btn-icon" title="Leave circle" disabled={leaving} onClick={leaveCircle}>
              <Icon name="logout" size={15} />
            </button>
          )}
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {tab === 'files' && <CircleFiles circle={circle} userDid={userDid} onToast={onToast} />}
        {tab === 'chat' && <CircleChat circle={circle} userDid={userDid} channel={channel} onlineDids={onlineDids} onToast={onToast} />}
        {tab === 'members' && <CircleMembers circle={circle} channel={channel} onlineDids={onlineDids} onToast={onToast} />}
        {tab === 'pending' && isOwnerOrAdmin && <CirclePending circle={circle} channel={channel} onToast={onToast} />}
      </div>

      {showTransfer && (
        <TransferOwnershipModal
          circle={circle}
          onClose={() => setShowTransfer(false)}
          onTransferred={() => { setShowTransfer(false); onNeedsRefresh(); }}
          onToast={onToast}
        />
      )}
    </div>
  );
}

// ─── Transfer ownership modal ───────────────────────────────────────────────

function TransferOwnershipModal({ circle, onClose, onTransferred, onToast }: {
  circle: CircleSummary;
  onClose: () => void;
  onTransferred: () => void;
  onToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [members, setMembers] = useState<CircleMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyDid, setBusyDid] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        // @ts-ignore
        const result = await window.__TAURI__?.core.invoke('list_circle_members', { circleId: circle.circle_id });
        setMembers(dedupeMembersByDid(result?.members || []).filter((m: CircleMember) => m.role !== 'owner'));
      } catch (e) {
        onToast(`Failed to load members: ${e}`, 'error');
      } finally {
        setLoading(false);
      }
    })();
  }, [circle.circle_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const transferTo = async (did: string) => {
    if (!window.confirm(`Transfer ownership of "${circleName(circle)}" to ${memberDisplayName(did)}? You'll become a regular member.`)) return;
    setBusyDid(did);
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('transfer_circle_ownership', { circleId: circle.circle_id, newOwnerDid: did });
      onToast('Ownership transferred', 'success');
      onTransferred();
    } catch (e) {
      onToast(`Transfer failed: ${e}`, 'error');
    } finally {
      setBusyDid(null);
    }
  };

  return (
    <div className="oli-modal-overlay" onClick={onClose}>
      <div className="oli-modal" onClick={e => e.stopPropagation()}>
        <div className="oli-modal-header">
          <h3>Transfer Ownership</h3>
          <button className="oli-modal-close" onClick={onClose}><Icon name="x" size={18} /></button>
        </div>
        <div className="oli-modal-body">
          <p className="oli-hint" style={{ marginTop: 0, marginBottom: 12 }}>
            Pick a member to become the new owner. You'll become a regular member.
          </p>
          {loading ? (
            <p className="oli-hint">Loading members…</p>
          ) : members.length === 0 ? (
            <p className="oli-hint">No other active members to transfer to.</p>
          ) : (
            <div className="oli-picker-list">
              {members.map(m => (
                <button
                  key={memberDidOf(m)}
                  className="oli-picker-row"
                  disabled={busyDid !== null}
                  onClick={() => transferTo(memberDidOf(m))}
                >
                  <span className="oli-member-avatar" style={{ width: 30, height: 30, fontSize: 12 }}>
                    {initialsOf(memberDisplayName(memberDidOf(m)))}
                  </span>
                  <span style={{ flex: 1 }}>{memberDisplayName(memberDidOf(m))}</span>
                  {m.role && <span className={`oli-role-pill ${roleClass(m.role)}`}>{m.role}</span>}
                  {busyDid === memberDidOf(m) && <Icon name="refresh" size={13} />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Files tab ──────────────────────────────────────────────────────────────

function CircleFiles({ circle, userDid, onToast }: {
  circle: CircleSummary;
  userDid?: string;
  onToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const space = `circle:${circle.circle_id}`;
  const [files, setFiles] = useState<FileRecord[]>([]);
  // Files someone ELSE shared into this circle. `list_files` only ever shows
  // what THIS device itself put in the local circle:<id> Lance table — an
  // inbound Share activity from another member lands in the ActivityStore
  // inbox (via the sync worker's pull), never in that local files table. So
  // "everyone in the circle can see it" requires merging both sources here.
  const [received, setReceived] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ current: 0, total: 0, fileName: '' });
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState<{ name: string; src: string } | null>(null);
  const [viewingActivityId, setViewingActivityId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const loadReqRef = useRef(0);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    const reqId = ++loadReqRef.current;
    try {
      // @ts-ignore
      const [data, timeline] = await Promise.all([
        window.__TAURI__?.core.invoke('list_files', { space }),
        window.__TAURI__?.core.invoke('get_timeline', { space }).catch(() => []),
      ]);
      if (reqId !== loadReqRef.current) return;
      const localFiles: FileRecord[] = data?.files || [];
      setFiles(localFiles);
      const localIds = new Set(localFiles.map(f => f.id));
      const shares: Activity[] = (timeline || []).filter((a: Activity) =>
        !!a.object_name && a.actor !== userDid && !(a.object_id && localIds.has(a.object_id))
      );
      setReceived(shares);
    } catch (e) {
      if (reqId !== loadReqRef.current) return;
      onToast(`Failed to load files: ${e}`, 'error');
    } finally {
      if (reqId === loadReqRef.current) setLoading(false);
    }
  }, [space, userDid]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadFiles();
    // Keep the circle's shared files current without requiring a manual
    // refresh — matches the Circles list's own 10s background poll.
    const interval = setInterval(loadFiles, 15000);
    return () => clearInterval(interval);
  }, [loadFiles]);

  const uploadPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    setIsUploading(true);
    let ok = 0, fail = 0;
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const name = basenameOf(p);
      setUploadProgress({ current: i + 1, total: paths.length, fileName: name });
      try {
        // @ts-ignore
        const result = await window.__TAURI__?.core.invoke('upload_file_from_path', {
          fileName: name, filePath: '/', space, mimeType: '', srcPath: p,
        });
        if (result?.success) ok++;
      } catch (e) {
        fail++;
        console.error('Upload failed:', e);
      }
    }
    setIsUploading(false);
    setUploadProgress({ current: 0, total: 0, fileName: '' });
    onToast(fail > 0 ? `Uploaded ${ok}/${paths.length} — ${fail} failed` : `Uploaded ${ok} file${ok > 1 ? 's' : ''}`, fail > 0 ? 'error' : 'success');
    loadFiles();
  };

  const uploadFiles = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    setIsUploading(true);
    let ok = 0, fail = 0;
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      setUploadProgress({ current: i + 1, total: fileList.length, fileName: file.name });
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let base64 = '';
        const chunkSize = 8192;
        for (let j = 0; j < bytes.length; j += chunkSize) {
          base64 += String.fromCharCode(...Array.from(bytes.subarray(j, j + chunkSize)));
        }
        base64 = btoa(base64);
        // @ts-ignore
        const result = await window.__TAURI__?.core.invoke('upload_file', {
          fileName: file.name, filePath: '/', space,
          mimeType: file.type || 'application/octet-stream', content: base64,
        });
        if (result?.success) ok++;
      } catch (e) {
        fail++;
        console.error('Upload failed:', e);
      }
    }
    setIsUploading(false);
    setUploadProgress({ current: 0, total: 0, fileName: '' });
    onToast(fail > 0 ? `Uploaded ${ok}/${fileList.length} — ${fail} failed` : `Uploaded ${ok} file${ok > 1 ? 's' : ''}`, fail > 0 ? 'error' : 'success');
    loadFiles();
  };

  const onBrowseClick = async () => {
    // @ts-ignore
    if (window.__TAURI__) {
      try {
        // @ts-ignore
        const selected = await window.__TAURI__.core.invoke('plugin:dialog|open', {
          options: { multiple: true, directory: false, title: 'Select files to upload' },
        });
        if (selected == null) return;
        const paths = Array.isArray(selected) ? selected : [selected];
        if (paths.length > 0) { await uploadPaths(paths); return; }
      } catch (e) {
        console.error('Native dialog unavailable, falling back:', e);
      }
    }
    fileInputRef.current?.click();
  };

  const deleteFile = async (id: string, name: string) => {
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('delete_file', { fileId: id, space });
      onToast(`Deleted "${name}"`, 'success');
      loadFiles();
    } catch (e) {
      onToast(`Delete failed: ${e}`, 'error');
    }
  };

  const viewFile = async (f: FileRecord) => {
    if (!f.content_cas) { onToast('No local content for this file', 'error'); return; }
    try {
      // @ts-ignore
      const content = await window.__TAURI__?.core.invoke('get_file_content', { fileId: f.id, space });
      let bytes: Uint8Array;
      if (typeof content === 'string') {
        const binary = atob(content);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      } else {
        bytes = new Uint8Array(content);
      }
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: f.mime_type || 'application/octet-stream' });
      setPreview({ name: f.name, src: URL.createObjectURL(blob) });
    } catch (e) {
      onToast(`File not available locally: ${e}`, 'error');
    }
  };

  // Received files have no local CAS entry yet — fetch through Rust/reqwest
  // (bypasses WebView2 CSP/CORS), same mechanism the Inbox's View button uses.
  const viewReceived = async (a: Activity) => {
    if (!a.object_url) { onToast('Backend has not enriched this activity yet — try again shortly', 'error'); return; }
    setViewingActivityId(a.id);
    try {
      // @ts-ignore
      const b64: string = await window.__TAURI__?.core.invoke('fetch_blob', { url: a.object_url, did: userDid || 'unknown' });
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      setPreview({ name: a.object_name || 'file', src: URL.createObjectURL(blob) });
    } catch (e) {
      onToast(`View failed: ${e}`, 'error');
    } finally {
      setViewingActivityId(null);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation();
    setDragOver(false); dragCounterRef.current = 0;
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) uploadFiles(dropped);
  };

  return (
    <div
      className="file-layout"
      onDragEnter={e => { e.preventDefault(); dragCounterRef.current++; setDragOver(true); }}
      onDragOver={e => e.preventDefault()}
      onDragLeave={e => { e.preventDefault(); dragCounterRef.current--; if (dragCounterRef.current === 0) setDragOver(false); }}
      onDrop={onDrop}
    >
      <div
        className={`dropzone-bar${dragOver ? ' drag-over' : ''}${isUploading ? ' uploading' : ''}`}
        onClick={onBrowseClick}
      >
        <span className="dz-icon">{isUploading ? '⏳' : dragOver ? '📥' : '☁️'}</span>
        <div className="dz-text">
          {isUploading
            ? <><strong>{uploadProgress.fileName}</strong><span className="dz-hint"> — uploading {uploadProgress.current}/{uploadProgress.total}</span></>
            : <><strong>Drop files here</strong><span className="dz-hint"> or click to browse · shared with this circle</span></>}
        </div>
        <input ref={fileInputRef} type="file" multiple className="hidden" onChange={e => {
          if (e.target.files?.length) { uploadFiles(Array.from(e.target.files)); e.target.value = ''; }
        }} />
      </div>

      <div className="files-panel">
        <div className="files-head">
          <h2>Files <span className="count-badge">{files.length + received.length}</span></h2>
          <div className="files-actions">
            <button className="ghost-btn" onClick={loadFiles} disabled={loading}>{loading ? '⏳' : '🔄'} Refresh</button>
          </div>
        </div>

        {files.length === 0 && received.length === 0 ? (
          <div className="empty">
            <span className="empty-icon">📂</span>
            <p>No files yet</p>
            <span>Drop files above to share them with this circle</span>
          </div>
        ) : (
          <div className="file-grid">
            {files.map((f, idx) => (
              <div className="file-card" key={f.id} style={{ animationDelay: `${idx * 40}ms` }}>
                <div className="file-thumb">{getFileIcon(f.name, f.mime_type)}</div>
                <div className="file-meta">
                  <span className="file-name" title={f.name}>{f.name}</span>
                  <span className="file-sub">
                    {formatBytes(f.size_bytes)}
                    {f.created_at && <><span className="dot" />{formatDate(f.created_at)}</>}
                  </span>
                </div>
                <div className="file-card-actions">
                  <button className="action-btn view-btn" onClick={e => { e.stopPropagation(); viewFile(f); }} title="View file">👁</button>
                  <button className="action-btn del-btn" onClick={e => { e.stopPropagation(); deleteFile(f.id, f.name); }} title="Delete file">🗑️</button>
                </div>
              </div>
            ))}
            {received.map((a, idx) => (
              <div className="file-card" key={a.id} style={{ animationDelay: `${(files.length + idx) * 40}ms` }}>
                <div className="file-thumb">{getFileIcon(a.object_name || '')}</div>
                <div className="file-meta">
                  <span className="file-name" title={a.object_name}>{a.object_name}</span>
                  <span className="file-sub">
                    shared by {memberDisplayName(a.actor)}
                  </span>
                </div>
                <div className="file-card-actions">
                  <button
                    className="action-btn view-btn"
                    onClick={e => { e.stopPropagation(); viewReceived(a); }}
                    disabled={viewingActivityId === a.id}
                    title="View file"
                  >
                    {viewingActivityId === a.id ? '⏳' : '👁'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {preview && (
        <div className="preview-overlay" onClick={() => setPreview(null)}>
          <div className="preview-modal" onClick={e => e.stopPropagation()}>
            <div className="preview-header">
              <span className="preview-title" title={preview.name}>{preview.name}</span>
              <button className="close-btn" onClick={() => setPreview(null)}>✕</button>
            </div>
            <div className="preview-body">
              <img src={preview.src} alt={preview.name} className="preview-img" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Chat tab ───────────────────────────────────────────────────────────────

// Backend broadcast payload (CircleController.send_message's `activity` map)
// omits fields our stored/REST-fetched Activity rows always have (created_at,
// status) — fill in sane defaults so a live-pushed message sorts and renders
// the same as one that came back from list_circle_messages.
function normalizeBroadcastActivity(payload: any): Activity {
  return {
    status: 'delivered',
    created_at: Date.now() * 1000,
    ...payload,
  } as Activity;
}

const TYPING_BROADCAST_THROTTLE_MS = 2000;
const TYPING_INDICATOR_TIMEOUT_MS = 3000;

// A locally-synthesized, ephemeral notice in the chat feed — joins, leaves,
// ownership changes. Not persisted, not a real Activity; purely a live UI
// event so the chat reads like a modern chat app instead of needing a
// separate notification surface.
interface SystemEvent { id: string; text: string; at: number }

function CircleChat({ circle, userDid, channel, onlineDids, onToast }: {
  circle: CircleSummary;
  userDid?: string;
  channel: Channel | null;
  onlineDids: Set<string>;
  onToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [messages, setMessages] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  // messageId -> pinned_by did. Sourced from GET /pins on load (authoritative
  // — the backend's DID-scoped storage means this can't be read off the
  // message activities themselves) and kept live via message_pinned/
  // message_unpinned broadcasts, matching the backend's actual permission
  // model: owner/admin can unpin anything, everyone else only their own pin.
  const [pinnedBy, setPinnedBy] = useState<Map<string, string>>(new Map());
  const [systemEvents, setSystemEvents] = useState<SystemEvent[]>([]);
  const [typingDids, setTypingDids] = useState<Set<string>>(new Set());
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastTypingSentRef = useRef(0);
  const typingTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const isOwnerOrAdmin = circle.role === 'owner' || circle.role === 'admin';
  // Matches CirclePermissions: send_message/pin_message allow owner/admin/
  // member; audience (over-capacity joiners) and restricted (muted) can't.
  const canParticipate = circle.role === 'owner' || circle.role === 'admin' || circle.role === 'member';

  const loadMessages = useCallback(async () => {
    setLoading(true);
    try {
      // Pull straight from the backend (authenticated outbox + inbox, filtered
      // to this circle's space) rather than the local store — the background
      // inbox-sync worker still 401s with the demo token, so the local store
      // never gets circle messages. This shows the sender's own message (their
      // outbox) and others' messages (their inbox) as soon as the send lands.
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('list_circle_messages', { circleId: circle.circle_id });
      const rows = (result?.messages || []) as Activity[];
      const dedup = Array.from(new Map(rows.map(m => [m.id, m])).values());
      dedup.sort((a, b) => a.created_at - b.created_at);
      setMessages(dedup);
    } catch (e) {
      onToast(`Failed to load messages: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [circle.circle_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadPins = useCallback(async () => {
    try {
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('list_circle_pins', { circleId: circle.circle_id });
      const rows = (result?.pins || []) as { message_id: string; pinned_by: string }[];
      setPinnedBy(new Map(rows.map(p => [p.message_id, p.pinned_by])));
    } catch (e) {
      console.warn('Failed to load pins:', e);
    }
  }, [circle.circle_id]);

  // Initial load, plus a slow fallback poll for messages — the live channel
  // below is the primary delivery path now; this just reconciles anything
  // the socket missed (a dropped connection, a message sent before we
  // joined, etc). Pins are seeded once here per the backend team's note
  // ("call GET /pins once on load") and otherwise stay live via broadcasts.
  useEffect(() => {
    loadMessages();
    loadPins();
    const interval = setInterval(loadMessages, 20000);
    return () => clearInterval(interval);
  }, [loadMessages, loadPins]);

  // Live channel (owned by CircleDetail, shared across tabs) — covers
  // new_message / message_deleted / message_pinned / message_unpinned
  // (mirroring what the REST controllers broadcast), typing, and presence.
  useEffect(() => {
    if (!channel) return;
    const typingTimeouts = typingTimeoutsRef.current;

    const onNewMessage = (payload: any) => {
      const incoming = normalizeBroadcastActivity(payload);
      setMessages(prev => {
        const idx = prev.findIndex(m => m.id === incoming.id);
        if (idx !== -1) {
          // Confirms our own optimistically-shown message (see send()) —
          // replace it with the authoritative broadcast copy rather than
          // just skipping, so it stops looking "pending" once this lands.
          const next = [...prev];
          next[idx] = incoming;
          return next.sort((a, b) => a.created_at - b.created_at);
        }
        return [...prev, incoming].sort((a, b) => a.created_at - b.created_at);
      });
    };
    const onMessageDeleted = (payload: { message_id: string }) => {
      setMessages(prev => prev.filter(m => m.id !== payload.message_id));
    };
    const onMessagePinned = (payload: { message_id: string; pinned_by: string }) => {
      setPinnedBy(prev => new Map(prev).set(payload.message_id, payload.pinned_by));
    };
    const onMessageUnpinned = (payload: { message_id: string }) => {
      setPinnedBy(prev => {
        const next = new Map(prev);
        next.delete(payload.message_id);
        return next;
      });
    };
    const onTyping = (payload: { did: string }) => {
      if (!payload.did || payload.did === userDid) return;
      setTypingDids(prev => new Set(prev).add(payload.did));
      const existing = typingTimeouts.get(payload.did);
      if (existing) clearTimeout(existing);
      typingTimeouts.set(payload.did, setTimeout(() => {
        setTypingDids(prev => {
          const next = new Set(prev);
          next.delete(payload.did);
          return next;
        });
        typingTimeouts.delete(payload.did);
      }, TYPING_INDICATOR_TIMEOUT_MS));
    };

    const pushSystemEvent = (text: string) => {
      setSystemEvents(prev => [...prev, { id: `sys-${Date.now()}-${Math.random()}`, text, at: Date.now() * 1000 }]);
    };
    const onMemberLeft = (payload: { member_did?: string }) => {
      if (payload?.member_did) pushSystemEvent(`${memberDisplayName(payload.member_did)} left the circle`);
    };
    const onOwnershipTransferred = (payload: { new_owner_did?: string }) => {
      if (payload?.new_owner_did) pushSystemEvent(`${memberDisplayName(payload.new_owner_did)} is now the owner`);
    };
    // Inert until the backend broadcasts these (see CircleDetail's note) —
    // wired now so it activates automatically once it does.
    const onMemberJoined = (payload: { member_did?: string }) => {
      if (payload?.member_did) pushSystemEvent(`${memberDisplayName(payload.member_did)} joined the circle`);
    };
    const onMemberRemoved = (payload: { member_did?: string }) => {
      if (payload?.member_did) pushSystemEvent(`${memberDisplayName(payload.member_did)} was removed`);
    };
    const onMemberMuted = (payload: { member_did?: string }) => {
      if (payload?.member_did) pushSystemEvent(`${memberDisplayName(payload.member_did)} was muted`);
    };

    // Ref-scoped `off` on cleanup — this channel is shared with CircleDetail
    // and CircleMembers, which have their own listeners for several of these
    // same event names; an unscoped `off(event)` would remove those too.
    const refNewMessage = channel.on('new_message', onNewMessage);
    const refMessageDeleted = channel.on('message_deleted', onMessageDeleted);
    const refMessagePinned = channel.on('message_pinned', onMessagePinned);
    const refMessageUnpinned = channel.on('message_unpinned', onMessageUnpinned);
    const refTyping = channel.on('typing', onTyping);
    const refMemberLeft = channel.on('member_left', onMemberLeft);
    const refOwnershipTransferred = channel.on('ownership_transferred', onOwnershipTransferred);
    const refMemberJoined = channel.on('member_joined', onMemberJoined);
    const refMemberRemoved = channel.on('member_removed', onMemberRemoved);
    const refMemberMuted = channel.on('member_muted', onMemberMuted);

    return () => {
      channel.off('new_message', refNewMessage);
      channel.off('message_deleted', refMessageDeleted);
      channel.off('message_pinned', refMessagePinned);
      channel.off('message_unpinned', refMessageUnpinned);
      channel.off('typing', refTyping);
      channel.off('member_left', refMemberLeft);
      channel.off('ownership_transferred', refOwnershipTransferred);
      channel.off('member_joined', refMemberJoined);
      channel.off('member_removed', refMemberRemoved);
      channel.off('member_muted', refMemberMuted);
      typingTimeouts.forEach(t => clearTimeout(t));
      typingTimeouts.clear();
      setTypingDids(new Set());
    };
  }, [channel, userDid]);

  // systemEvents is ephemeral/local — clear it when switching circles so a
  // stale "X joined" notice from a previous circle doesn't linger.
  useEffect(() => { setSystemEvents([]); }, [circle.circle_id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, systemEvents.length]);

  const notifyTyping = () => {
    const now = Date.now();
    if (now - lastTypingSentRef.current < TYPING_BROADCAST_THROTTLE_MS) return;
    lastTypingSentRef.current = now;
    channel?.push('typing', {});
  };

  const send = async () => {
    const content = text.trim();
    if (!content) return;
    const rawJson = JSON.stringify({ content });
    // Client-generated id so the message can appear the instant Send is
    // clicked instead of waiting out the full REST round-trip (backend does
    // several sequential storage reads per send — see get_role/expand_recipients
    // in CircleSync — which is where the multi-second delay actually comes
    // from, not the transport). The real new_message broadcast arrives with
    // this same id and replaces this optimistic entry (see onNewMessage).
    const clientId = `msg_${circle.circle_id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const optimistic = {
      id: clientId,
      actor: userDid || '',
      activity_type: 'Message',
      space: `circle:${circle.circle_id}`,
      raw_json: rawJson,
      status: 'sending',
      created_at: Date.now() * 1000,
    } as Activity;
    setMessages(prev => [...prev, optimistic].sort((a, b) => a.created_at - b.created_at));
    setText('');
    setSending(true);
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('send_circle_message', {
        circleId: circle.circle_id,
        rawJson,
        id: clientId,
      });
      // No extra reload here — the new_message broadcast (or, if the socket
      // is briefly down, the 20s periodic loadMessages poll already running)
      // reconciles this. Firing another REST call right after the send just
      // doubles the network round-trips for no benefit.
    } catch (e) {
      setMessages(prev => prev.filter(m => m.id !== clientId));
      setText(content);
      onToast(`Send failed: ${e}`, 'error');
    } finally {
      setSending(false);
    }
  };

  const deleteMessage = async (messageId: string) => {
    if (!window.confirm('Delete this message?')) return;
    const prevMessages = messages;
    setMessages(prev => prev.filter(m => m.id !== messageId));
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('delete_circle_message', { circleId: circle.circle_id, messageId });
      onToast('Message deleted', 'success');
      // Reconcile with the backend (authoritative source of truth).
      await loadMessages();
    } catch (e) {
      setMessages(prevMessages);
      onToast(`Delete failed: ${e}`, 'error');
    }
  };

  const togglePin = async (messageId: string, currentlyPinned: boolean) => {
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke(currentlyPinned ? 'unpin_circle_message' : 'pin_circle_message', {
        circleId: circle.circle_id,
        messageId,
      });
      setPinnedBy(prev => {
        const next = new Map(prev);
        if (currentlyPinned) next.delete(messageId); else next.set(messageId, userDid || '');
        return next;
      });
      onToast(currentlyPinned ? 'Message unpinned' : '📌 Message pinned', 'success');
    } catch (e) {
      onToast(`${currentlyPinned ? 'Unpin' : 'Pin'} failed: ${e}`, 'error');
    }
  };

  const typingNames = Array.from(typingDids).map(memberDisplayName);

  // Unified, time-sorted feed: real chat messages, non-Message activities
  // (Joined/JoinRequest — rendered as system pills, not garbled bubbles),
  // and locally-synthesized live events (member_left, etc.), interleaved
  // like a real chat app rather than kept in separate UI surfaces.
  type FeedItem =
    | { kind: 'message'; id: string; at: number; data: Activity }
    | { kind: 'system'; id: string; at: number; text: string };
  const feed: FeedItem[] = [
    ...messages.map(m => {
      const eventText = describeActivityEvent(m);
      return eventText
        ? ({ kind: 'system', id: m.id, at: m.created_at, text: eventText } as FeedItem)
        : ({ kind: 'message', id: m.id, at: m.created_at, data: m } as FeedItem);
    }),
    ...systemEvents.map(s => ({ kind: 'system', id: s.id, at: s.at, text: s.text } as FeedItem)),
  ].sort((a, b) => a.at - b.at);

  return (
    <div className="oli-chat">
      {onlineDids.size > 0 && (
        <div className="oli-chat-presence">
          <span className="oli-sync-dot" />
          <span>{onlineDids.size} online</span>
        </div>
      )}

      <div className="oli-chat-scroll">
        {loading && feed.length === 0 ? (
          <div className="oli-circle-empty"><span className="oli-empty-badge"><Icon name="comments" size={24} /></span><p>Loading…</p></div>
        ) : feed.length === 0 ? (
          <div className="oli-circle-empty">
            <span className="oli-empty-badge"><Icon name="comments" size={24} /></span>
            <h3>No messages yet</h3>
            <p>Say hello to the circle</p>
          </div>
        ) : (
          feed.map(item => {
            if (item.kind === 'system') {
              return (
                <div key={item.id} className="oli-system-row">
                  <span className="oli-system-pill">{item.text}</span>
                </div>
              );
            }
            const m = item.data;
            const mine = !!(userDid && m.actor === userDid);
            const pinnedByDid = pinnedBy.get(m.id);
            const pinned = pinnedByDid !== undefined;
            // Mirrors CirclePermissions.can_unpin?/3: owner/admin can unpin
            // anything, everyone else only the pin they made themselves.
            const canUnpinThis = isOwnerOrAdmin || pinnedByDid === userDid;
            const isSending = m.status === 'sending';
            return (
              <div key={m.id} className={`oli-msg-row ${mine ? 'mine' : 'theirs'}`} style={isSending ? { opacity: 0.6 } : undefined}>
                {!mine && <span className="oli-msg-sender">{memberDisplayName(m.actor)}</span>}
                <div className={`oli-msg-bubble${pinned ? ' pinned' : ''}`}>
                  {pinned && <span className="oli-msg-pinned-tag"><Icon name="pin" size={11} /> Pinned</span>}
                  <div>{messageText(m)}</div>
                </div>
                <div className="oli-msg-foot">
                  <span className="oli-msg-time">{isSending ? 'Sending…' : formatTimeMicros(m.created_at)}</span>
                  {/* pin_message permission: owner/admin/member (not audience/restricted) */}
                  {canParticipate && (!pinned || canUnpinThis) && (
                    <button className="oli-msg-act" onClick={() => togglePin(m.id, pinned)} title={pinned ? 'Unpin message' : 'Pin message'}>
                      <Icon name="pin" size={13} />
                    </button>
                  )}
                  {mine && (
                    <button className="oli-msg-act" onClick={() => deleteMessage(m.id)} title="Delete message">
                      <Icon name="trash" size={13} />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {typingNames.length > 0 && (
        <div className="oli-chat-typing">
          {typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing…
        </div>
      )}

      {canParticipate ? (
        <div className="oli-chat-composer">
          <input
            value={text}
            onChange={e => { setText(e.target.value); notifyTyping(); }}
            onKeyDown={e => { if (e.key === 'Enter' && !sending) send(); }}
            placeholder="Type a message…"
          />
          <button className="oli-chat-send" onClick={send} disabled={sending || !text.trim()} aria-label="Send">
            <Icon name="send" size={16} />
          </button>
        </div>
      ) : (
        <div className="oli-audience-notice">
          <Icon name={circle.role === 'restricted' ? 'mute' : 'eye'} size={14} />
          <span>
            {circle.role === 'audience'
              ? "You're in audience mode (this circle is full) — you can read messages but can't send or pin."
              : circle.role === 'restricted'
              ? "You've been muted in this circle — you can read messages but can't send or pin until an admin restores your access."
              : "You can't send messages in this circle right now."}
          </span>
        </div>
      )}
    </div>
  );
}

// ─── Members tab ──────────────────────────────────────────────────────────────

function CircleMembers({ circle, channel, onlineDids, onToast }: {
  circle: CircleSummary;
  channel: Channel | null;
  onlineDids: Set<string>;
  onToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [members, setMembers] = useState<CircleMember[]>([]);
  const [loading, setLoading] = useState(false);
  const canManage = circle.role === 'owner' || circle.role === 'admin';

  const loadMembers = useCallback(async () => {
    setLoading(true);
    try {
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('list_circle_members', { circleId: circle.circle_id });
      setMembers(dedupeMembersByDid(result?.members || []));
    } catch (e) {
      onToast(`Failed to load members: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [circle.circle_id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { loadMembers(); }, [loadMembers]);

  // Live roster updates — a leave, join, approval, removal, mute, or
  // ownership transfer all change this list for everyone immediately.
  // member_joined/member_removed/member_muted are now broadcast by
  // CircleSync too (see CircleDetail's note).
  useEffect(() => {
    if (!channel) return;
    // Ref-scoped off — this channel is shared with CircleDetail/CircleChat,
    // which have their own listeners for several of these same event names;
    // an unscoped `off(event)` would remove those too.
    const refMemberLeft = channel.on('member_left', loadMembers);
    const refOwnershipTransferred = channel.on('ownership_transferred', loadMembers);
    const refMemberJoined = channel.on('member_joined', loadMembers);
    const refMemberRemoved = channel.on('member_removed', loadMembers);
    const refMemberMuted = channel.on('member_muted', loadMembers);
    return () => {
      channel.off('member_left', refMemberLeft);
      channel.off('ownership_transferred', refOwnershipTransferred);
      channel.off('member_joined', refMemberJoined);
      channel.off('member_removed', refMemberRemoved);
      channel.off('member_muted', refMemberMuted);
    };
  }, [channel, loadMembers]);

  const removeMember = async (did: string) => {
    if (!window.confirm(`Remove ${shortenDid(did)} from the circle?`)) return;
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('remove_circle_member', { circleId: circle.circle_id, memberDid: did });
      onToast('Member removed', 'success');
      loadMembers();
    } catch (e) {
      onToast(`Remove failed: ${e}`, 'error');
    }
  };

  const muteMember = async (did: string) => {
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('mute_circle_member', { circleId: circle.circle_id, memberDid: did });
      onToast('Member muted', 'success');
      loadMembers();
    } catch (e) {
      onToast(`Mute failed: ${e}`, 'error');
    }
  };

  return (
    <div style={{ overflowY: 'auto', flex: 1 }}>
      <div className="oli-list-toolbar">
        <button className="oli-btn oli-btn-sm" onClick={loadMembers} disabled={loading}>
          <Icon name="refresh" size={13} /> {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {members.length === 0 ? (
        <div className="oli-circle-empty"><span className="oli-empty-badge"><Icon name="users" size={24} /></span><p>No members</p></div>
      ) : (
        members.map(m => (
          <div key={memberDidOf(m)} className="oli-member-row">
            <span className="oli-member-avatar">
              {initialsOf(memberDisplayName(memberDidOf(m)))}
              {onlineDids.has(memberDidOf(m)) && <span className="oli-online-dot" title="Online" />}
            </span>
            <div className="oli-member-info">
              <div className="oli-member-name">{memberDisplayName(memberDidOf(m))}</div>
              {m.role && <span className={`oli-role-pill ${roleClass(m.role)}`} style={{ marginTop: 4 }}>{m.role}</span>}
            </div>
            {canManage && m.role !== 'owner' && (
              <div className="oli-member-actions">
                <button className="oli-btn oli-btn-sm oli-btn-icon" title="Mute" onClick={() => muteMember(memberDidOf(m))}><Icon name="mute" size={14} /></button>
                <button className="oli-btn oli-btn-sm oli-btn-icon oli-btn-danger" title="Remove" onClick={() => removeMember(memberDidOf(m))}><Icon name="ban" size={14} /></button>
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
}

// ─── Pending tab ────────────────────────────────────────────────────────────

function CirclePending({ circle, channel, onToast }: {
  circle: CircleSummary;
  channel: Channel | null;
  onToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [pending, setPending] = useState<CircleMember[]>([]);
  const [loading, setLoading] = useState(false);

  const loadPending = useCallback(async () => {
    setLoading(true);
    try {
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('list_pending_members', { circleId: circle.circle_id });
      setPending(result?.pending || []);
    } catch (e) {
      onToast(`Failed to load pending requests: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [circle.circle_id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { loadPending(); }, [loadPending]);

  // Live updates: a new request (join_requested) or another admin resolving
  // one (member_joined on approve, member_removed on deny/remove) should
  // refresh this list immediately instead of only on manual Refresh — this
  // is the tab an owner is most likely to have open right when it matters.
  useEffect(() => {
    if (!channel) return;
    const refJoinRequested = channel.on('join_requested', loadPending);
    const refMemberJoined = channel.on('member_joined', loadPending);
    const refMemberRemoved = channel.on('member_removed', loadPending);
    return () => {
      channel.off('join_requested', refJoinRequested);
      channel.off('member_joined', refMemberJoined);
      channel.off('member_removed', refMemberRemoved);
    };
  }, [channel, loadPending]);

  const approve = async (did: string) => {
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('approve_member', { circleId: circle.circle_id, memberDid: did });
      onToast('Approved', 'success');
      loadPending();
    } catch (e) {
      onToast(`Approve failed: ${e}`, 'error');
    }
  };

  const deny = async (did: string) => {
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('deny_member', { circleId: circle.circle_id, memberDid: did });
      onToast('Denied', 'success');
      loadPending();
    } catch (e) {
      onToast(`Deny failed: ${e}`, 'error');
    }
  };

  return (
    <div style={{ overflowY: 'auto', flex: 1 }}>
      <div className="oli-list-toolbar">
        <button className="oli-btn oli-btn-sm" onClick={loadPending} disabled={loading}>
          <Icon name="refresh" size={13} /> {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {pending.length === 0 ? (
        <div className="oli-circle-empty"><span className="oli-empty-badge"><Icon name="clock" size={24} /></span><p>No pending requests</p></div>
      ) : (
        pending.map(m => (
          <div key={memberDidOf(m)} className="oli-member-row">
            <span className="oli-member-avatar">{initialsOf(memberDisplayName(memberDidOf(m)))}</span>
            <div className="oli-member-info">
              <div className="oli-member-name">{memberDisplayName(memberDidOf(m))}</div>
              <span className="oli-member-name" style={{ fontSize: 11, opacity: 0.5, fontWeight: 400 }}>wants to join</span>
            </div>
            <div className="oli-member-actions">
              <button className="oli-btn oli-btn-sm oli-btn-primary" onClick={() => approve(memberDidOf(m))}><Icon name="check" size={13} /> Approve</button>
              <button className="oli-btn oli-btn-sm oli-btn-danger" onClick={() => deny(memberDidOf(m))}><Icon name="x" size={13} /> Deny</button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
