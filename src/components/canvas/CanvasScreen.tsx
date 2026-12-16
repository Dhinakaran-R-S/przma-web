'use client';

import { useEffect, useRef, useState } from 'react';
import type { CanvasItem } from '@/lib/pzdb/canvas-vault';
import { getFileBytes, type FileRecord } from '@/lib/pzdb/files-vault';
import FileTile from '../files/FileTile';
import { formatBytes, isImageFile } from '../vault/fileUtils';
import './canvas.css';

export interface CanvasEntry {
  item: CanvasItem;
  file: FileRecord | null; // null = the referenced file no longer exists (deleted from Vault)
}

/** Loads a file's bytes into an object URL for preview (image/audio/video),
 *  same pattern as fileUtils.tsx's FileThumbnail but generalized to the media
 *  kinds a canvas card actually renders inline. */
function useMediaObjectUrl(file: FileRecord | null, kind: 'image' | 'audio' | 'video' | null) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!file || !kind) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    (async () => {
      try {
        const bytes = await getFileBytes(file);
        if (!cancelled) {
          const blob = new Blob([bytes as BlobPart], { type: file.mimeType });
          objectUrl = URL.createObjectURL(blob);
          setSrc(objectUrl);
        }
      } catch (e) {
        console.error('canvas: failed to load blob from CAS', e);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file, kind]);
  return src;
}

const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'weba']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v']);

/** Falls back to the filename extension when mimeType is empty/generic
 *  (e.g. "application/octet-stream") — same reasoning isImageFile already
 *  applies for images; audio/video previously had no such fallback, so a
 *  file uploaded with a weak MIME type silently got no edit button at all. */
export function mediaKind(file: FileRecord): 'image' | 'audio' | 'video' | null {
  if (isImageFile(file.name, file.mimeType)) return 'image';
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (file.mimeType.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio';
  if (file.mimeType.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
  return null;
}

function CardContent({ file, item }: { file: FileRecord; item: CanvasItem }) {
  const kind = mediaKind(file);
  const src = useMediaObjectUrl(file, kind);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || kind !== 'video' || item.trimStart == null || item.trimEnd == null) return;
    const start = item.trimStart;
    const end = item.trimEnd;
    v.currentTime = start;
    const onTimeUpdate = () => {
      if (v.currentTime >= end) {
        v.pause();
        v.currentTime = start;
      }
    };
    v.addEventListener('timeupdate', onTimeUpdate);
    return () => v.removeEventListener('timeupdate', onTimeUpdate);
  }, [kind, item.trimStart, item.trimEnd]);

  if (kind === 'image') {
    return src ? (
      <img src={src} alt={file.name} className="canvas-card-media" />
    ) : (
      <div className="canvas-card-icon"><FileTile name={file.name} mime={file.mimeType} cacheKey={`canvas:${file.id}`} /></div>
    );
  }
  if (kind === 'video') {
    return src ? (
      <video ref={videoRef} src={src} controls className="canvas-card-media" />
    ) : (
      <div className="canvas-card-icon"><FileTile name={file.name} mime={file.mimeType} cacheKey={`canvas:${file.id}`} /></div>
    );
  }
  if (kind === 'audio') {
    return (
      <div className="canvas-card-audio">
        <div className="canvas-card-icon"><FileTile name={file.name} mime={file.mimeType} cacheKey={`canvas:${file.id}`} /></div>
        {src && <audio src={src} controls className="canvas-card-audio-el" />}
      </div>
    );
  }
  return <div className="canvas-card-icon"><FileTile name={file.name} mime={file.mimeType} cacheKey={`canvas:${file.id}`} /></div>;
}

function CanvasCard({
  entry,
  onMove,
  onRemove,
  onOpen,
  onEdit,
}: {
  entry: CanvasEntry;
  onMove: (item: CanvasItem, x: number, y: number) => void;
  onRemove: (item: CanvasItem) => void;
  onOpen: (file: FileRecord) => void;
  onEdit: (entry: CanvasEntry) => void;
}) {
  const { item, file } = entry;
  const [pos, setPos] = useState({ x: item.x, y: item.y });
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => setPos({ x: item.x, y: item.y }), [item.x, item.y]);

  const editable = file != null && mediaKind(file) != null;

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('.canvas-card-remove, .canvas-card-edit, audio, video')) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, originX: pos.x, originY: pos.y };
    draggingRef.current = false;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) draggingRef.current = true;
    if (!draggingRef.current) return;
    setPos({ x: Math.max(0, dragRef.current.originX + dx), y: Math.max(0, dragRef.current.originY + dy) });
  };

  const onPointerUp = () => {
    if (dragRef.current && draggingRef.current) {
      onMove(item, pos.x, pos.y);
    } else if (dragRef.current && !draggingRef.current && file) {
      onOpen(file);
    }
    dragRef.current = null;
    draggingRef.current = false;
  };

  return (
    <div
      className="canvas-card"
      style={{ left: pos.x, top: pos.y, width: item.width, height: item.height }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      data-testid="canvas-card"
    >
      <button
        type="button"
        className="canvas-card-remove"
        onClick={() => onRemove(item)}
        title="Remove from canvas"
        aria-label="Remove from canvas"
      >
        ×
      </button>
      {editable && (
        <button
          type="button"
          className="canvas-card-edit"
          onClick={() => onEdit(entry)}
          title="Open in studio"
          aria-label="Open in studio"
        >
          ✎
        </button>
      )}
      {file ? (
        <>
          <CardContent file={file} item={item} />
          <div className="canvas-card-label">
            <span className="canvas-card-name">{file.name}</span>
            <span className="canvas-card-size">{formatBytes(file.sizeBytes)}</span>
          </div>
        </>
      ) : (
        <div className="canvas-card-missing">file removed from vault</div>
      )}
    </div>
  );
}

export default function CanvasScreen({
  entries,
  status,
  isUploading,
  uploadProgress,
  onBrowse,
  onDropFiles,
  onAddFromVault,
  onMove,
  onRemove,
  onOpen,
  onEdit,
}: {
  entries: CanvasEntry[];
  status: string;
  isUploading: boolean;
  uploadProgress: { current: number; total: number; fileName: string };
  onBrowse: () => void;
  onDropFiles: (files: File[]) => void;
  onAddFromVault: () => void;
  onMove: (item: CanvasItem, x: number, y: number) => void;
  onRemove: (item: CanvasItem) => void;
  onOpen: (file: FileRecord) => void;
  onEdit: (entry: CanvasEntry) => void;
}) {
  const [dragOver, setDragOver] = useState(false);

  return (
    <div
      className={`canvas-board${dragOver ? ' canvas-board-dragover' : ''}`}
      data-testid="canvas-status"
      data-status={status}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length > 0) onDropFiles(files);
      }}
    >
      <div className="canvas-toolbar">
        <h1>Canvas</h1>
        <button type="button" className="oli-btn oli-btn-sm oli-btn-primary" onClick={onBrowse}>
          Upload and place
        </button>
        <button type="button" className="oli-btn oli-btn-sm" onClick={onAddFromVault}>
          Add from Vault
        </button>
        {isUploading && (
          <span className="canvas-toolbar-status">
            uploading {uploadProgress.current}/{uploadProgress.total} — {uploadProgress.fileName}
          </span>
        )}
      </div>

      <div className="canvas-surface">
        {entries.length === 0 && !isUploading && (
          <div className="canvas-empty">
            <strong>Lay your files out side by side</strong>
            Drop files here, or use the buttons above. Drag them around as you like.
          </div>
        )}
        {entries.map((entry) => (
          <CanvasCard key={entry.item.id} entry={entry} onMove={onMove} onRemove={onRemove} onOpen={onOpen} onEdit={onEdit} />
        ))}
      </div>
    </div>
  );
}
