import { useState, useEffect, useCallback, useRef, DragEvent } from 'react';
import { FileRecord, FileThumbnail, formatBytes, formatDate, basenameOf } from './fileUtils';
import FileCardMenu from './FileCardMenu';

const COMMONS_SPACE = 'commons';

// Public, global space: anything dropped here is broadcast to everyone
// browsing the Commons (see main.rs upload_file/upload_file_from_path —
// landing a file directly in a shared space now queues a Share activity
// automatically, the same as using the Share dialog from Vault).
export default function CommonsScreen() {
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ current: 0, total: 0, fileName: '' });
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState<{ name: string; src: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const loadReqRef = useRef(0);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const loadFiles = useCallback(async () => {
    setLoading(true);
    const reqId = ++loadReqRef.current;
    try {
      const data = await window.__TAURI__?.core.invoke('list_files', { space: COMMONS_SPACE });
      if (reqId !== loadReqRef.current) return;
      setFiles(data?.files || []);
    } catch (e) {
      if (reqId !== loadReqRef.current) return;
      console.error('Failed to load Commons files:', e);
    } finally {
      if (reqId === loadReqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => { loadFiles(); }, [loadFiles]);

  const uploadPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    setIsUploading(true);
    let ok = 0, fail = 0;
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const name = basenameOf(p);
      setUploadProgress({ current: i + 1, total: paths.length, fileName: name });
      try {
        const result = await window.__TAURI__?.core.invoke('upload_file_from_path', {
          fileName: name, filePath: '/', space: COMMONS_SPACE, mimeType: '', srcPath: p,
        });
        if (result?.success) ok++;
      } catch (e) {
        fail++;
        console.error('Upload failed:', e);
      }
    }
    setIsUploading(false);
    setUploadProgress({ current: 0, total: 0, fileName: '' });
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
        const result = await window.__TAURI__?.core.invoke('upload_file', {
          fileName: file.name, filePath: '/', space: COMMONS_SPACE,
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
    loadFiles();
  };

  const onBrowseClick = async () => {
    if (window.__TAURI__) {
      try {
        const selected = await window.__TAURI__.core.invoke('plugin:dialog|open', {
          options: { multiple: true, directory: false, title: 'Select files to publish to the Commons' },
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
    if (!window.confirm(`Remove "${name}" from the Commons?`)) return;
    try {
      await window.__TAURI__?.core.invoke('delete_file', { fileId: id, space: COMMONS_SPACE });
      loadFiles();
    } catch (e) {
      console.error('Delete failed:', e);
    }
  };

  // Bulk delete — single confirm + single reload for the whole selection,
  // mirroring VaultScreen's deleteAllFiles pattern rather than firing one
  // confirm dialog and one reload per file.
  const deleteSelected = async (targets: FileRecord[]) => {
    if (targets.length === 0) return;
    if (!window.confirm(`Remove ${targets.length} file${targets.length > 1 ? 's' : ''} from the Commons?`)) return;
    for (const f of targets) {
      try {
        await window.__TAURI__?.core.invoke('delete_file', { fileId: f.id, space: COMMONS_SPACE });
      } catch (e) {
        console.error('Delete failed for', f.name, e);
      }
    }
    loadFiles();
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

  const viewFile = async (f: FileRecord) => {
    if (!f.content_cas) return;
    try {
      const content = await window.__TAURI__?.core.invoke('get_file_content', { fileId: f.id, space: COMMONS_SPACE });
      let bytes: Uint8Array;
      if (typeof content === 'string') {
        const binary = atob(content);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      } else {
        bytes = new Uint8Array(content as any);
      }
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: f.mime_type || 'application/octet-stream' });
      setPreview({ name: f.name, src: URL.createObjectURL(blob) });
    } catch (e) {
      console.error('File not available locally:', e);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation();
    setDragOver(false); dragCounterRef.current = 0;
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) uploadFiles(dropped);
  };

  return (
    <div className="oli-content-inner">
      <div className="oli-screen-head">
        <h1>Commons</h1>
        <p>Public · Anyone can see what's shared here</p>
      </div>

      <div
        className="file-layout"
        style={{ padding: '12px 9px 0' }}
        onDragEnter={e => { e.preventDefault(); dragCounterRef.current++; setDragOver(true); }}
        onDragOver={e => e.preventDefault()}
        onDragLeave={e => { e.preventDefault(); dragCounterRef.current--; if (dragCounterRef.current === 0) setDragOver(false); }}
        onDrop={onDrop}
      >
        <div className={`dropzone-bar${dragOver ? ' drag-over' : ''}${isUploading ? ' uploading' : ''}`} onClick={onBrowseClick}>
          <span className="dz-icon">{isUploading ? '⏳' : dragOver ? '📥' : '🌍'}</span>
          <div className="dz-text">
            {isUploading
              ? <><strong>{uploadProgress.fileName}</strong><span className="dz-hint"> — uploading {uploadProgress.current}/{uploadProgress.total}</span></>
              : <><strong>Drop files here</strong><span className="dz-hint"> or click to browse · published to everyone</span></>}
          </div>
          {isUploading && (
            <div className="dz-progress">
              <div className="progress-bar-track">
                <div className="progress-bar-fill" style={{ width: `${(uploadProgress.current / Math.max(uploadProgress.total, 1)) * 100}%` }} />
              </div>
            </div>
          )}
          <input ref={fileInputRef} type="file" multiple className="hidden" onChange={e => {
            if (e.target.files?.length) { uploadFiles(Array.from(e.target.files)); e.target.value = ''; }
          }} />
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
                  className="ghost-btn danger"
                  onClick={() => { deleteSelected(files.filter(f => selected.has(f.id))); exitSelectMode(); }}
                  disabled={selected.size === 0}
                >
                  🗑️ Delete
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
                  ☑ Select
                </button>
                <button className="ghost-btn" onClick={loadFiles} disabled={loading}>{loading ? '⏳' : '🔄'} Refresh</button>
              </div>
            </div>
          )}

          {files.length === 0 ? (
            <div className="empty">
              <span className="empty-icon">🌍</span>
              <p>Nothing in the Commons yet</p>
              <span>Drop files above to publish them for everyone</span>
            </div>
          ) : (
            <div className="file-grid">
              {files.map((f, idx) => {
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
                  <div className="file-thumb"><FileThumbnail file={f} /></div>
                  <div className="file-meta">
                    <span className="file-name" title={f.name}>{f.name}</span>
                    <span className="file-sub">
                      {formatBytes(f.size_bytes)}
                      {f.created_at && <><span className="dot" />{formatDate(f.created_at)}</>}
                    </span>
                  </div>
                  {!selectMode && (
                    <FileCardMenu
                      actions={[
                        { label: 'View', icon: '👁', onClick: () => viewFile(f) },
                        { label: 'Remove', icon: '🗑️', onClick: () => deleteFile(f.id, f.name), danger: true },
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
