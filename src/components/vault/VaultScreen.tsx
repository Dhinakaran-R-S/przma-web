'use client';

import { VAULT_NAME } from '@/lib/labels';
import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { FileRecord, formatBytes, formatDate } from './fileUtils';
import FileTile from '@/components/files/FileTile';
import { getFileBytes } from '@/lib/pzdb/files-vault';
import FileCardMenu from './FileCardMenu';
import Icon from '@/components/app-shell/Icon';

/**
 * Copied unchanged from przma-files-desktop/ui/mobile/VaultScreen.tsx —
 * this component never touched Tauri either, purely presentational/prop-driven.
 * The only edits are the two import paths above (./fileUtils, ./FileCardMenu
 * now point at the browser-adapted versions in this same folder).
 */
/** The file's bytes from this device (or the server when they are not here yet), for its preview. */
async function localBlob(f: FileRecord): Promise<Blob> {
  const bytes = await getFileBytes({ contentCas: f.content_cas!, mimeType: f.mime_type ?? '', did: f.did ?? '', sizeBytes: f.size_bytes });
  return new Blob([bytes as BlobPart], { type: f.mime_type || '' });
}

export default function VaultScreen({
  files,
  sharedCas = {},
  isUploading,
  uploadProgress,
  onBrowse,
  tabs,
  onDropFiles,
  onRefresh,
  onDeleteAll,
  onView,
  onShare,
  onDelete,
  onDeleteMany,
  onShareMany,
}: {
  files: FileRecord[];
  sharedCas?: Record<string, string[]>;
  isUploading: boolean;
  uploadProgress: { current: number; total: number; fileName: string };
  onBrowse: () => void;
  /** Files and Storage, shown under the heading. */
  tabs?: ReactNode;
  onDropFiles: (files: File[]) => void;
  onRefresh: () => void;
  onDeleteAll: () => void;
  onView: (f: FileRecord) => void;
  onShare: (f: FileRecord) => void;
  onDelete: (id: string, name: string) => void;
  onDeleteMany: (files: FileRecord[]) => void;
  onShareMany: (files: FileRecord[]) => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  const dragCounter = useRef(0);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    dragCounter.current = 0;
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) onDropFiles(dropped);
  };

  const exitSelectMode = () => { setSelectMode(false); setSelected(new Set()); };

  const toggleSelected = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(files.map((f) => f.id)));

  const selectedFiles = files.filter((f) => selected.has(f.id));

  return (
    <div className="oli-content-inner">
      <div className="oli-screen-head">
        <h1>{VAULT_NAME}</h1>
        <p>Your private files. Only you can see them, unless you choose to share one.</p>
      </div>
      {tabs}

      <div
        className="file-layout"
       
        onDragEnter={(e) => { e.preventDefault(); dragCounter.current++; setDragOver(true); }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={(e) => { e.preventDefault(); dragCounter.current--; if (dragCounter.current === 0) setDragOver(false); }}
        onDrop={onDrop}
      >
        <div
          className={`dropzone-bar${dragOver ? ' drag-over' : ''}${isUploading ? ' uploading' : ''}`}
          onClick={onBrowse}
        >
          <span className="dz-icon"><Icon name="upload" size={20} strokeWidth={1.8} /></span>
          <div className="dz-text">
            {isUploading
              ? <><strong>{uploadProgress.fileName}</strong><span className="dz-hint"> — uploading {uploadProgress.current}/{uploadProgress.total}</span></>
              : <><strong>Drop files here</strong><span className="dz-hint"> or click to browse · any file type</span></>}
          </div>
          {isUploading && (
            <div className="dz-progress">
              <div className="progress-bar-track">
                <div className="progress-bar-fill" style={{ width: `${(uploadProgress.current / Math.max(uploadProgress.total, 1)) * 100}%` }} />
              </div>
            </div>
          )}
        </div>

        <div className="files-panel">
          {selectMode ? (
            <div className="selection-bar">
              <div className="selection-left">
                <button className="selection-close-btn" onClick={exitSelectMode} aria-label="Cancel selection" title="Cancel">✕</button>
                <span className="selection-count">{selected.size} selected</span>
              </div>
              <div className="selection-actions">
                <button className="ghost-btn" onClick={selectAll} disabled={files.length === 0}>Select all</button>
                <button
                  className="ghost-btn"
                  onClick={() => onShareMany(selectedFiles)}
                  disabled={selected.size === 0}
                >
                  <Icon name="share" size={15} /> Share
                </button>
                <button
                  className="ghost-btn danger"
                  onClick={() => { onDeleteMany(selectedFiles); exitSelectMode(); }}
                  disabled={selected.size === 0}
                >
                  <Icon name="trash" size={15} /> Delete
                </button>
              </div>
            </div>
          ) : (
            <div className="files-head">
              <h2>Files <span className="count-badge">{files.length}</span></h2>
              <div className="files-actions">
                <button
                  className="ghost-btn select-toggle-btn"
                  onClick={() => setSelectMode(true)}
                  disabled={files.length === 0}
                >
                  Select
                </button>
                <button className="ghost-btn" onClick={onRefresh}>Refresh</button>
                <button className="ghost-btn danger" onClick={onDeleteAll} disabled={files.length === 0}>Delete all</button>
              </div>
            </div>
          )}

          {files.length === 0 ? (
            <div className="empty">
              <span className="empty-icon"><Icon name="folder" size={30} strokeWidth={1.5} /></span>
              <p>Your {VAULT_NAME.toLowerCase()} is empty</p>
              <span>Add a photo, a document, anything. It stays private until you share it.</span>
              <button type="button" className="ghost-btn" onClick={onBrowse} data-testid="vault-add-first">Add your first file</button>
            </div>
          ) : (
            <div className="file-grid">
              {files.map((f, idx) => {
                const sharedTo = f.content_cas ? sharedCas[f.content_cas] : undefined;
                const isSelected = selected.has(f.id);
                return (
                <div
                  className={`file-card${selectMode ? ' selectable' : ''}${isSelected ? ' selected' : ''}`}
                  key={f.id}
                  style={{ animationDelay: `${idx * 40}ms` }}
                  onClick={selectMode ? () => toggleSelected(f.id) : undefined}
                >
                  {selectMode && (
                    <span className="file-select-check" aria-hidden="true">{isSelected ? '✓' : ''}</span>
                  )}
                  <div className="file-thumb"><FileTile name={f.name} mime={f.mime_type} size={f.size_bytes} cacheKey={`v:${f.content_cas ?? f.id}`} load={f.content_cas ? () => localBlob(f) : undefined} /></div>
                  <div className="file-meta">
                    <span className="file-name" title={f.name}>{f.name}</span>
                    <span className="file-sub">
                      {formatBytes(f.size_bytes)}
                      {f.created_at && <><span className="dot" />{formatDate(f.created_at)}</>}
                    </span>
                    {sharedTo && sharedTo.length > 0 && (
                      <span className="shared-badge" title={`Shared to ${sharedTo.join(', ')}`}>
                        Shared with {sharedTo.join(', ')}
                      </span>
                    )}
                  </div>
                  {!selectMode && (
                    <FileCardMenu
                      actions={[
                        { label: 'View', icon: 'eye', onClick: () => onView(f) },
                        { label: 'Share', icon: 'share', onClick: () => onShare(f) },
                        { label: 'Delete', icon: 'trash', onClick: () => onDelete(f.id, f.name), danger: true },
                      ]}
                    />
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
