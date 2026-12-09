import { useState, useEffect, useCallback, useRef } from 'react';

// ─── Types ───────────────────────────────────────────────────────────────────
export interface Activity {
  id: string;
  actor: string;
  activity_type: string;
  space: string;
  object_id?: string;
  object_cas?: string;
  object_name?: string;
  object_url?: string;   // backend-enriched HTTP URL for direct fetch
  status: string;
  created_at: number;
}

interface MessagesProps {
  view?: 'inbox' | 'outbox';
  userDid?: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function shortenDid(did: string): string {
  if (!did) return '?';
  return did.replace('did:web:', '').substring(0, 20);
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


function getVerbLabel(verb: string): string {
  switch (verb) {
    case 'przma:Share':
    case 'Share': return 'shared';
    case 'przma:Revoke':
    case 'Revoke': return 'revoked access to';
    case 'przma:Pin':
    case 'Pin': return 'pinned';
    case 'przma:Archive':
    case 'Archive': return 'archived';
    default: return 'published';
  }
}

// ─── Inbox Tab ───────────────────────────────────────────────────────────────

interface InboxProps {
  userDid?: string;
}

interface FilePreview {
  name: string;
  data: string; // blob: URL or text content
  type: 'image' | 'video' | 'text' | 'pdf' | 'unsupported';
  mimeType: string;
}

function InboxTab({ userDid }: InboxProps) {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);
  // Ref ensures pollInbox is permanently stable (empty useCallback deps), so
  // the setInterval effect never re-runs and intervals never stack.
  const lastCursorRef = useRef<number>(0);
  const [savedActivities, setSavedActivities] = useState<Set<string>>(new Set());
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<FilePreview | null>(null);

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const loadInbox = useCallback(async () => {
    setLoading(true);
    try {
      const fetchSpace = async (space: string) => {
        try {
          return await window.__TAURI__?.core.invoke('get_timeline', { space }) as Activity[];
        } catch {
          return [];
        }
      };
      const [commons, circle] = await Promise.all([
        fetchSpace('commons'),
        fetchSpace('circle:default')
      ]);
      const result = [...commons, ...circle].sort((a, b) => b.created_at - a.created_at);

      setActivities(result);
      lastCursorRef.current = result.length > 0 ? Math.max(...result.map(a => a.created_at)) : Date.now() * 1000;
    } catch (e) {
      showToast(`Failed to load inbox: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  const pollInbox = useCallback(async () => {
    if (lastCursorRef.current === 0) return;
    try {
      const since = lastCursorRef.current;
      const fetchSpaceSince = async (space: string) => {
        try {
          return await window.__TAURI__?.core.invoke('get_timeline_since', { space, sinceMicros: since }) as Activity[];
        } catch {
          return [];
        }
      };
      const [commons, circle] = await Promise.all([
        fetchSpaceSince('commons'),
        fetchSpaceSince('circle:default')
      ]);

      const newActivities = [...commons, ...circle].sort((a, b) => b.created_at - a.created_at);

      if (newActivities.length > 0) {
        lastCursorRef.current = newActivities[0].created_at;
        setActivities(prev => {
          const combined = [...prev, ...newActivities].sort((a, b) => b.created_at - a.created_at);
          return Array.from(new Map(combined.map(item => [item.id, item])).values());
        });
      }
    } catch (e) {
      console.error('Poll failed:', e);
    }
  }, []);


  const detectFileType = (filename: string): 'image' | 'video' | 'text' | 'pdf' | 'unsupported' => {
    const ext = filename.toLowerCase().split('.').pop() || '';
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext)) return 'image';
    if (['mp4', 'webm', 'ogg', 'mov'].includes(ext)) return 'video';
    if (['txt', 'log', 'md', 'json', 'xml'].includes(ext)) return 'text';
    if (['pdf'].includes(ext)) return 'pdf';
    return 'unsupported';
  };

  const getMimeType = (filename: string): string => {
    const ext = filename.toLowerCase().split('.').pop() || '';
    const mimeMap: Record<string, string> = {
      'jpg': 'image/jpeg',
      'jpeg': 'image/jpeg',
      'png': 'image/png',
      'gif': 'image/gif',
      'webp': 'image/webp',
      'bmp': 'image/bmp',
      'mp4': 'video/mp4',
      'webm': 'video/webm',
      'ogg': 'video/ogg',
      'mov': 'video/quicktime',
      'pdf': 'application/pdf',
    };
    return mimeMap[ext] || 'application/octet-stream';
  };

  const testViewRemote = async (activity: Activity) => {
    if (!activity.object_name) return;
    setViewingId(activity.id);
    try {
      const fileType = detectFileType(activity.object_name);
      const mimeType = getMimeType(activity.object_name);
      const did = userDid || 'unknown';
      let displaySrc = '';

      if (activity.object_url) {
        // Fetch through Rust/reqwest (bypasses WebView2 CSP/CORS restrictions).
        // Returns base64-encoded bytes.
        // @ts-ignore
        const b64: string = await window.__TAURI__.core.invoke('fetch_blob', {
          url: activity.object_url,
          did,
        });
        const binaryStr = atob(b64);
        const binaryBytes = new Uint8Array(binaryStr.length);
        for (let i = 0; i < binaryStr.length; i++) {
          binaryBytes[i] = binaryStr.charCodeAt(i);
        }
        const blob = new Blob([binaryBytes], { type: mimeType });
        displaySrc = fileType === 'text'
          ? await blob.text()
          : URL.createObjectURL(blob);
      } else {
        throw new Error('No blob URL in activity — backend has not enriched this activity yet.');
      }

      setPreview({ name: activity.object_name, data: displaySrc, type: fileType, mimeType });
      showToast(`✅ Viewing: ${activity.object_name}`, 'success');
    } catch (e) {
      showToast(`View failed: ${e}`, 'error');
    } finally {
      setViewingId(null);
    }
  };

  const testSaveRemote = async (activity: Activity) => {
    setSavingId(activity.id);
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('save_remote_activity', {
        payload: {
          activity_id: activity.id,
          space: activity.space,
          object_cas: activity.object_cas,
          object_name: activity.object_name,
          actor: activity.actor,
        }
      });

      setSavedActivities(prev => new Set([...prev, activity.id]));
      showToast(`✅ Saved to vault: ${activity.object_name}`, 'success');
    } catch (e) {
      showToast(`Save failed: ${e}`, 'error');
    } finally {
      setSavingId(null);
    }
  };

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleteActivity = async (activity: Activity) => {
    if (!window.confirm(`Delete this activity from "${activity.object_name || 'file'}"?`)) return;
    setDeletingId(activity.id);
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('remote_delete_activity', { activityId: activity.id });
      setActivities(prev => prev.filter(a => a.id !== activity.id));
      showToast('🗑️ Deleted', 'success');
    } catch (e) {
      showToast(`Delete failed: ${e}`, 'error');
    } finally {
      setDeletingId(null);
    }
  };

  // Mount once: initial load + stable 5-second poll.
  // pollInbox uses lastCursorRef (not state) so this effect never re-runs,
  // preventing duplicate intervals from stacking up.
  useEffect(() => {
    loadInbox();
    const interval = setInterval(pollInbox, 5000);
    return () => clearInterval(interval);
  }, [loadInbox, pollInbox]);

  const sorted = [...activities].sort((a, b) => b.created_at - a.created_at);

  return (
    <div className="messages-panel">
      {/* Header */}
      <div className="messages-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingBottom: '12px', marginBottom: '16px', borderBottom: '1px solid var(--border)' }}>
        <button onClick={loadInbox} disabled={loading} className="ghost-btn">
          {loading ? '⏳' : '🔄'} Refresh
        </button>
      </div>

      {/* Content */}
      {loading && sorted.length === 0 ? (
        <div className="empty-state">
          <div className="spinner" />
          Loading activities...
        </div>
      ) : sorted.length === 0 ? (
        <div className="empty-state">
          <p>📭 No activities yet</p>
          <small>Public shares will appear here</small>
        </div>
      ) : (
        <div className="activity-list">
          {sorted.map(activity => (
            <div key={activity.id} className="activity-item">
              <div className="activity-header">
                <div className="actor-info">
                  <span className="actor">{shortenDid(activity.actor)}</span>
                  <span className="action">{getVerbLabel(activity.activity_type)}</span>
                  <span className="object-name">{activity.object_name || 'file'}</span>
                </div>
                <span className="timestamp">{formatTimeMicros(activity.created_at)}</span>
              </div>

              <div className="activity-details">
                <div className="meta">
                  <span className="space-tag public">circle</span>
                </div>

                <div className="actions">
                  <button
                    onClick={() => testViewRemote(activity)}
                    disabled={viewingId === activity.id}
                    className="btn btn-secondary"
                    style={{ marginLeft: '4px' }}
                    title="View Remote Activity"
                  >
                    {viewingId === activity.id ? '⏳' : '🔍'} View
                  </button>
                  <button
                    onClick={() => testSaveRemote(activity)}
                    disabled={savingId === activity.id}
                    className="btn btn-secondary"
                    style={{ marginLeft: '4px' }}
                    title="Save to Remote Vault"
                  >
                    {savedActivities.has(activity.id) ? '✅ Saved' : savingId === activity.id ? '⏳' : '💾 Save'}
                  </button>
                  <button
                    onClick={() => deleteActivity(activity)}
                    disabled={deletingId === activity.id}
                    className="btn btn-secondary"
                    style={{ marginLeft: '4px' }}
                    title="Delete Activity"
                  >
                    {deletingId === activity.id ? '⏳' : '🗑️'} Delete
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className={`toast ${toast.type}`}>
          {toast.msg}
        </div>
      )}

      {/* File Preview Modal */}
      {preview && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.7)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
        }} onClick={() => setPreview(null)}>
          <div style={{
            background: 'var(--bg-0)',
            borderRadius: '8px',
            padding: '20px',
            maxWidth: '90vw',
            maxHeight: '90vh',
            overflow: 'auto',
            position: 'relative',
          }} onClick={e => e.stopPropagation()}>
            <button
              onClick={() => setPreview(null)}
              style={{
                position: 'absolute',
                top: '10px',
                right: '10px',
                background: 'none',
                border: 'none',
                fontSize: '24px',
                cursor: 'pointer',
                color: 'var(--text)',
              }}
            >
              ✕
            </button>
            <h3 style={{ marginTop: 0, color: 'var(--text)' }}>{preview.name}</h3>

            {preview.type === 'image' && (
              <img
                src={preview.data}
                alt={preview.name}
                style={{ maxWidth: '100%', maxHeight: '70vh', borderRadius: '4px' }}
                onError={() => console.error('[PRZMA] Image load failed, src was:', preview.data)}
              />
            )}
            {preview.type === 'video' && (
              <video controls style={{ maxWidth: '100%', maxHeight: '70vh', borderRadius: '4px' }}>
                <source src={preview.data} type={preview.mimeType} />
                Your browser does not support video playback
              </video>
            )}
            {preview.type === 'text' && (
              <pre style={{ background: 'var(--surface-2)', padding: '12px', borderRadius: '4px', overflow: 'auto', maxHeight: '70vh', color: 'var(--text)' }}>
                {preview.data}
              </pre>
            )}
            {preview.type === 'pdf' && (
              <iframe src={preview.data} style={{ width: '100%', height: '70vh', border: 'none', borderRadius: '4px' }} />
            )}
            {preview.type === 'unsupported' && (
              <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-dim)' }}>
                <p>File type not supported for preview</p>
                <p style={{ fontSize: '12px' }}>({preview.name})</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Outbox Tab ──────────────────────────────────────────────────────────────

interface OutboxProps { }

function OutboxTab({ }: OutboxProps) {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const loadOutbox = useCallback(async () => {
    setLoading(true);
    try {
      const fetchSpace = async (space: string) => {
        try {
          return await window.__TAURI__?.core.invoke('get_outbox', { space }) as Activity[];
        } catch {
          return [];
        }
      };
      const [commons, circle] = await Promise.all([
        fetchSpace('commons'),
        fetchSpace('circle:default')
      ]);
      const result = [...commons, ...circle].sort((a, b) => b.created_at - a.created_at);
      setActivities(result);
    } catch (e) {
      showToast(`Failed to load outbox: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  const copyId = (id: string) => {
    navigator.clipboard.writeText(id);
    showToast('📋 Copied Activity ID', 'success');
  };

  const testViewRemote = async (activityId: string) => {
    try {
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('view_remote_activity', {
        activityId,
      });
      alert(`Remote Activity View Success:\n${JSON.stringify(result, null, 2)}`);
    } catch (e) {
      showToast(`View Remote failed: ${e}`, 'error');
    }
  };

  const testSaveRemote = async (activity: Activity) => {
    try {
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('save_remote_activity', {
        payload: {
          activity_id: activity.id,
          space: activity.space,
          object_cas: activity.object_cas,
          object_name: activity.object_name,
          actor: activity.actor,
        }
      });

      alert(`Save Success:\n${JSON.stringify(result, null, 2)}`);
    } catch (e) {
      showToast(`Save failed: ${e}`, 'error');
    }
  };

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleteActivity = async (activity: Activity) => {
    if (!window.confirm(`Delete this activity from "${activity.object_name || 'file'}"?`)) return;
    setDeletingId(activity.id);
    try {
      // @ts-ignore
      await window.__TAURI__?.core.invoke('remote_delete_activity', { activityId: activity.id });
      setActivities(prev => prev.filter(a => a.id !== activity.id));
      showToast('🗑️ Deleted', 'success');
    } catch (e) {
      showToast(`Delete failed: ${e}`, 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const [syncing, setSyncing] = useState(false);
  const syncFromServer = async () => {
    setSyncing(true);
    try {
      // @ts-ignore
      const result = await window.__TAURI__?.core.invoke('remote_list_outbox');
      const count = result?.count ?? result?.activities?.length ?? 0;
      showToast(`☁️ Server has ${count} outbox activities`, 'success');
    } catch (e) {
      showToast(`Sync failed: ${e}`, 'error');
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    loadOutbox();
    const interval = setInterval(loadOutbox, 10000);
    return () => clearInterval(interval);
  }, [loadOutbox]);

  const sorted = [...activities].sort((a, b) => b.created_at - a.created_at);

  return (
    <div className="messages-panel">
      {/* Header */}
      <div className="messages-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', paddingBottom: '12px', marginBottom: '16px', borderBottom: '1px solid var(--border)' }}>
        <button onClick={syncFromServer} disabled={syncing} className="ghost-btn" title="Check server outbox count">
          {syncing ? '⏳' : '☁️'} Sync
        </button>
        <button onClick={loadOutbox} disabled={loading} className="ghost-btn">
          {loading ? '⏳' : '🔄'} Refresh
        </button>
      </div>

      {/* Content */}
      {loading && sorted.length === 0 ? (
        <div className="empty-state">
          <div className="spinner" />
          Loading...
        </div>
      ) : sorted.length === 0 ? (
        <div className="empty-state">
          <p>📭 No published activities yet</p>
          <small>Share a file to see it here</small>
        </div>
      ) : (
        <div className="activity-list">
          {sorted.map(activity => (
            <div
              key={activity.id}
              className={`activity-item ${activity.status === 'pending' ? 'pending' : ''}`}
            >
              <div className="activity-header">
                <div className="name-section">
                  <span className="action">{getVerbLabel(activity.activity_type)}</span>
                  <span className="object-name">{activity.object_name || 'file'}</span>
                </div>
                <span className="timestamp">{formatTimeMicros(activity.created_at)}</span>
              </div>

              <div className="activity-details">
                <div className="meta">
                  <span className={`space-tag ${activity.space === 'commons' ? 'public' : 'circle'}`}>
                    {activity.space === 'commons' ? '🌍 Common' : activity.space.startsWith('circle') ? '⭕ Circle' : '🔒 Core'}
                  </span>

                  <div className="sync-status" style={{
                    color: activity.status === 'pending' ? '#ff9800' : activity.status === 'synced' ? '#4caf50' : '#666',
                    fontSize: '11px',
                    fontWeight: '600',
                  }}>
                    {activity.status === 'pending' && '⏳ Pending'}
                    {activity.status === 'synced' && '✅ Synced'}
                    {activity.status !== 'pending' && activity.status !== 'synced' && activity.status}
                  </div>
                </div>

                <div className="actions" style={{ display: 'flex', gap: '4px' }}>
                  <button
                    onClick={() => copyId(activity.id)}
                    className="btn btn-small"
                    title="Copy Activity ID"
                  >
                    📋 ID
                  </button>
                  <button
                    onClick={() => testViewRemote(activity.id)}
                    className="btn btn-small"
                    title="View Remote Activity"
                  >
                    🔍 View
                  </button>
                  <button
                    onClick={() => testSaveRemote(activity)}
                    className="btn btn-small"
                    title="Save to Remote Vault"
                  >
                    💾 Save
                  </button>
                  <button
                    onClick={() => deleteActivity(activity)}
                    disabled={deletingId === activity.id}
                    className="btn btn-small"
                    title="Delete Activity"
                  >
                    {deletingId === activity.id ? '⏳' : '🗑️'} Delete
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className={`toast ${toast.type}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}

// ─── Main Messages Component ──────────────────────────────────────────────────

export default function Messages({ view = 'inbox', userDid }: MessagesProps) {
  return (
    <div className="messages-container">
      {view === 'inbox' && (
        <InboxTab userDid={userDid} />
      )}

      {view === 'outbox' && (
        <OutboxTab />
      )}
    </div>
  );
}
