import { useState, useEffect } from 'react';

interface CircleOption {
  circle_id: string;
  name: string;
  [key: string]: any;
}

interface ShareDialogProps {
  isOpen: boolean;
  files?: {
    id: string;
    name: string;
    size_bytes: number;
  }[];
  onClose: () => void;
  onShare: (fileIds: string[], space: string, to: string[]) => Promise<void>;
}

type ShareMode = 'direct' | 'circle' | 'common';

function circleLabel(c: CircleOption): string {
  return c.name || c.circle_name || c.title || `Circle ${String(c.circle_id).slice(0, 8)}`;
}

export default function ShareDialog({
  isOpen,
  files,
  onClose,
  onShare,
}: ShareDialogProps) {
  const [sharing, setSharing] = useState(false);
  const [shareMode, setShareMode] = useState<ShareMode>('direct');
  const [recipientDid, setRecipientDid] = useState('');
  const [circleId, setCircleId] = useState('');
  const [circles, setCircles] = useState<CircleOption[]>([]);
  const [circlesLoading, setCirclesLoading] = useState(false);

  // Load the user's circles (by name) whenever the dialog opens on the
  // Circle tab, so sharing picks a circle from a list instead of requiring
  // the raw circle DID to be typed in by hand.
  //
  // list_my_circles returns the lean circle_members rows only — they never
  // carry a "name" field (that only lives on the separate circles-table row
  // returned by get_circle) — so without hydrating each one here, this
  // dropdown would show the id-derived fallback forever, not just briefly.
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setCirclesLoading(true);
    window.__TAURI__?.core.invoke('list_my_circles')
      .then(async (result: any) => {
        if (cancelled) return;
        const list: CircleOption[] = Array.isArray(result) ? result : (result?.circles || []);
        const hydrated = await Promise.all(list.map(async c => {
          try {
            const full = await window.__TAURI__?.core.invoke('get_circle', { circleId: c.circle_id });
            return full ? { ...c, ...full } : c;
          } catch {
            return c;
          }
        }));
        if (cancelled) return;
        setCircles(hydrated);
        setCircleId(prev => prev || hydrated[0]?.circle_id || '');
      })
      .catch(() => { if (!cancelled) setCircles([]); })
      .finally(() => { if (!cancelled) setCirclesLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen]);

  const handleShare = async () => {
    if (!files || files.length === 0) return;
    setSharing(true);
    try {
      let space = 'commons';
      let to: string[] = [];

      if (shareMode === 'direct') {
        space = 'circle:default';
        to = recipientDid
          .split(',')
          .map(did => did.trim())
          .filter(did => did.length > 0);
      } else if (shareMode === 'circle') {
        space = `circle:${circleId.trim()}`;
        to = ['#Public']; // Sharing to a circle makes it visible to every member of that circle
      } else if (shareMode === 'common') {
        space = 'commons';
        to = ['#Public'];
      }

      // One recipient choice, applied to every selected file at once — same
      // idea as WhatsApp forwarding one message to several chats. The caller
      // owns the per-file loop and the single aggregate toast, the same
      // pattern as deleteSelectedFiles — this dialog only collects the
      // recipient/space choice.
      await onShare(files.map(f => f.id), space, to);
      onClose();
    } finally {
      setSharing(false);
    }
  };

  if (!isOpen || !files || files.length === 0) return null;

  const totalSize = files.reduce((sum, f) => sum + f.size_bytes, 0);

  const isShareDisabled = () => {
    if (sharing) return true;
    if (shareMode === 'direct' && !recipientDid.trim()) return true;
    if (shareMode === 'circle' && !circleId.trim()) return true;
    return false;
  };

  return (
    <div className="share-dialog-overlay" onClick={onClose}>
      <div className="share-dialog" onClick={e => e.stopPropagation()}>
        <div className="dialog-header">
          <h3>{files.length === 1 ? `Share "${files[0].name}"` : `Share ${files.length} files`}</h3>
          <button className="close-btn" onClick={onClose}>✕</button>
        </div>

        <div className="dialog-body">
          {/* File Preview — single file gets its name/size; a multi-select
              shares one recipient choice across all of them, so the list
              stays compact rather than repeating the same form per file. */}
          {files.length === 1 ? (
            <div className="file-preview" style={{ marginBottom: '20px' }}>
              <div className="file-icon">📄</div>
              <div>
                <div className="file-name" style={{ fontWeight: 600 }}>{files[0].name}</div>
                <div className="file-size" style={{ color: 'var(--text-dim)', fontSize: '12px' }}>
                  {Math.round(files[0].size_bytes / 1024)} KB
                </div>
              </div>
            </div>
          ) : (
            <div className="file-preview" style={{ marginBottom: '20px', alignItems: 'flex-start' }}>
              <div className="file-icon">📄</div>
              <div style={{ minWidth: 0 }}>
                <div className="file-name" style={{ fontWeight: 600 }}>{files.length} files selected</div>
                <div className="file-size" style={{ color: 'var(--text-dim)', fontSize: '12px', marginBottom: '6px' }}>
                  {Math.round(totalSize / 1024)} KB total
                </div>
                <div style={{ maxHeight: '90px', overflowY: 'auto', fontSize: '12px', color: 'var(--text-dim)' }}>
                  {files.map(f => (
                    <div key={f.id} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Share Mode Selector */}
          <div className="share-modes" style={{ display: 'flex', gap: '8px', marginBottom: '20px', background: 'var(--surface-2)', padding: '4px', borderRadius: 'var(--radius)' }}>
            <button 
              className={`mode-btn ${shareMode === 'direct' ? 'active' : ''}`}
              onClick={() => setShareMode('direct')}
              style={{ flex: 1, padding: '8px', borderRadius: 'var(--radius-sm)', border: 'none', background: shareMode === 'direct' ? 'var(--accent)' : 'transparent', color: shareMode === 'direct' ? '#fff' : 'var(--text)', transition: 'var(--transition)' }}
            >
              👤 Direct
            </button>
            <button 
              className={`mode-btn ${shareMode === 'circle' ? 'active' : ''}`}
              onClick={() => setShareMode('circle')}
              style={{ flex: 1, padding: '8px', borderRadius: 'var(--radius-sm)', border: 'none', background: shareMode === 'circle' ? 'var(--accent)' : 'transparent', color: shareMode === 'circle' ? '#fff' : 'var(--text)', transition: 'var(--transition)' }}
            >
              ⭕ Circle
            </button>
            <button 
              className={`mode-btn ${shareMode === 'common' ? 'active' : ''}`}
              onClick={() => setShareMode('common')}
              style={{ flex: 1, padding: '8px', borderRadius: 'var(--radius-sm)', border: 'none', background: shareMode === 'common' ? 'var(--accent)' : 'transparent', color: shareMode === 'common' ? '#fff' : 'var(--text)', transition: 'var(--transition)' }}
            >
              🌍 Common
            </button>
          </div>

          {/* Dynamic Forms based on Mode */}
          {shareMode === 'direct' && (
            <div className="form-group animation-fade">
              <label className="form-label">Recipient DID</label>
              <input
                className="form-input"
                type="text"
                value={recipientDid}
                onChange={e => setRecipientDid(e.target.value)}
                placeholder="e.g. did:web:bob.com"
                autoFocus
              />
              <small className="note" style={{ display: 'block', marginTop: '6px', color: 'var(--text-dim)' }}>
                Share this file securely with a specific individual.
              </small>
            </div>
          )}

          {shareMode === 'circle' && (
            <div className="form-group animation-fade">
              <label className="form-label">Circle</label>
              {circlesLoading ? (
                <div className="note" style={{ color: 'var(--text-dim)', fontSize: '13px' }}>Loading your circles…</div>
              ) : circles.length === 0 ? (
                <div className="note" style={{ color: 'var(--text-dim)', fontSize: '13px' }}>
                  You're not a member of any circles yet.
                </div>
              ) : (
                <select
                  className="form-input"
                  value={circleId}
                  onChange={e => setCircleId(e.target.value)}
                  autoFocus
                >
                  {circles.map(c => (
                    <option key={c.circle_id} value={c.circle_id}>{circleLabel(c)}</option>
                  ))}
                </select>
              )}
              <small className="note" style={{ display: 'block', marginTop: '6px', color: 'var(--text-dim)' }}>
                Everyone in this circle will be able to see this file — it becomes part of the circle, not a private copy.
              </small>
            </div>
          )}

          {shareMode === 'common' && (
            <div className="form-group animation-fade" style={{ textAlign: 'center', padding: '20px', background: 'var(--surface-3)', borderRadius: 'var(--radius)' }}>
              <div style={{ fontSize: '32px', marginBottom: '10px' }}>🌍</div>
              <h4 style={{ margin: '0 0 4px', color: 'var(--text)' }}>Public Sharing</h4>
              <p style={{ margin: 0, color: 'var(--text-dim)', fontSize: '13px' }}>
                This file becomes part of the Commons — everyone browsing the Commons space can see and access it.
              </p>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="dialog-footer">
          <button
            onClick={onClose}
            className="btn-secondary"
            disabled={sharing}
          >
            Cancel
          </button>
          <button
            onClick={handleShare}
            className="btn-primary"
            disabled={isShareDisabled()}
          >
            {sharing ? '⏳ Sharing...' : files.length === 1 ? '📤 Share File' : `📤 Share ${files.length} Files`}
          </button>
        </div>
      </div>
    </div>
  );
}
