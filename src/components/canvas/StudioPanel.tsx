'use client';

import { useEffect, useState } from 'react';
import { mediaKind, type CanvasEntry } from './CanvasScreen';
import * as filesVault from '@/lib/pzdb/files-vault';
import * as canvasVault from '@/lib/pzdb/canvas-vault';
import { logActivitySafely } from '@/lib/pzdb/activity-log';
import ImageEditor from './editors/ImageEditor';
import AudioEditor from './editors/AudioEditor';
import VideoEditor from './editors/VideoEditor';
import './studio.css';
import { fileLabel } from '@/lib/note-action';

/**
 * The per-card "studio" overlay — picks the right editor for the entry's
 * file kind, loads its bytes once, and wires Save to the real persistence
 * path (new FileRecord version for image/audio, trim-range metadata for
 * video — see files-vault.saveNewVersion / canvas-vault.setTrim).
 */
export default function StudioPanel({
  vault,
  did,
  entry,
  onClose,
  onSaved,
  onRemoveFromCanvas,
}: {
  vault: string;
  did: string;
  entry: CanvasEntry;
  onClose: () => void;
  onSaved: () => void;
  onRemoveFromCanvas: () => Promise<void>;
}) {
  const { item, file } = entry;
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blobMissing, setBlobMissing] = useState(false);
  const kind = file ? mediaKind(file) : null;

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    let url: string | null = null;
    (async () => {
      try {
        const content = await filesVault.getFileBytes(file);
        if (cancelled) return;
        setBytes(content);
        if (kind === 'video') {
          url = URL.createObjectURL(new Blob([content as BlobPart], { type: file.mimeType }));
          setObjectUrl(url);
        }
      } catch (e) {
        if (cancelled) return;
        // NotFoundError here means the OPFS blob itself is gone — the same
        // "orphaned blob" gap findOrphanedFiles/cleanupOrphanedFiles handle
        // in Vault (usually storage eviction, since this app doesn't have a
        // persistent-storage grant on every browser). Distinguished from
        // other failures so the message tells the user something they can
        // actually act on, not a raw DOMException string.
        setBlobMissing(e instanceof DOMException && e.name === 'NotFoundError');
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, kind]);

  if (!file || !kind) return null;

  const saveNewVersion = async (newBytes: Uint8Array, mimeType: string) => {
    await filesVault.saveNewVersion(vault, file.id, newBytes, mimeType);
    logActivitySafely(vault, { type: 'Update', summary: `Edited ${fileLabel(file)}`, objectType: 'FileRecord', objectId: file.id, actor: did });
    onSaved();
    onClose();
  };

  const saveTrim = async (start: number, end: number) => {
    await canvasVault.setTrim(vault, item, start, end);
    logActivitySafely(vault, { type: 'Update', summary: `Set trim range on ${fileLabel(file)}`, objectType: 'CanvasItem', objectId: item.id, actor: did });
    onSaved();
    onClose();
  };

  const clearTrim = async () => {
    await canvasVault.setTrim(vault, item, null, null);
    onSaved();
    onClose();
  };

  return (
    <div className="studio-backdrop" onClick={onClose}>
      <div className="studio-panel" onClick={(e) => e.stopPropagation()}>
        <div className="studio-header">
          <span className="studio-title">{file.name}</span>
          <button type="button" className="studio-close" onClick={onClose} aria-label="Close studio">×</button>
        </div>

        {error && blobMissing && (
          <div className="studio-error">
            <p>
              This file&apos;s data is no longer available in this browser — likely cleared by the browser under
              storage pressure, since it was never granted persistent storage. The original is gone; re-upload it to
              get it back.
            </p>
            <button
              type="button"
              className="studio-save-btn"
              onClick={async () => {
                await onRemoveFromCanvas();
                onClose();
              }}
            >
              Remove from canvas
            </button>
          </div>
        )}
        {error && !blobMissing && <div className="studio-error">Couldn&apos;t load file: {error}</div>}

        {!error && kind === 'image' && bytes && (
          <ImageEditor bytes={bytes} mimeType={file.mimeType} onSave={saveNewVersion} onCancel={onClose} />
        )}
        {!error && kind === 'audio' && bytes && (
          <AudioEditor bytes={bytes} mimeType={file.mimeType} onSave={saveNewVersion} onCancel={onClose} />
        )}
        {!error && kind === 'video' && objectUrl && (
          <VideoEditor
            src={objectUrl}
            initialStart={item.trimStart}
            initialEnd={item.trimEnd}
            onSave={saveTrim}
            onCancel={onClose}
            onClear={clearTrim}
          />
        )}
        {!error && !bytes && !objectUrl && <div className="studio-loading">loading…</div>}
      </div>
    </div>
  );
}
