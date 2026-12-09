'use client';

import { useState, useEffect } from 'react';
import { getFileBytes } from '@/lib/pzdb/files-vault';

/**
 * Adapted from przma-files-desktop/ui/mobile/fileUtils.tsx. Identical in every
 * way except FileThumbnail: the desktop version reads blob bytes via
 * `window.__TAURI__.core.invoke('read_local_blob', { cas })`; this version
 * reads the exact same content_cas reference via cas.ts's get() — OPFS
 * instead of a Tauri-mediated local filesystem read, same CAS URI format
 * ("cas:<hash>"), same caller-facing behavior.
 */

export interface FileRecord {
  id: string;
  did?: string;
  name: string;
  size_bytes: number;
  mime_type?: string;
  created_at?: string;
  content_cas?: string;
  przma_uri?: string;
}

const FILE_ICONS: Record<string, string> = {
  image: '🖼️', video: '🎬', audio: '🎵',
  'application/pdf': '📕', 'application/zip': '📦', 'application/x-rar': '📦',
  text: '📝', font: '🔤',
};

export function getFileIcon(name: string, mime?: string): string {
  if (mime) {
    if (FILE_ICONS[mime]) return FILE_ICONS[mime];
    const category = mime.split('/')[0];
    if (FILE_ICONS[category]) return FILE_ICONS[category];
  }
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const extMap: Record<string, string> = {
    pdf: '📕', doc: '📄', docx: '📄', xls: '📊', xlsx: '📊', ppt: '📑', pptx: '📑',
    png: '🖼️', jpg: '🖼️', jpeg: '🖼️', gif: '🖼️', svg: '🖼️', webp: '🖼️',
    mp4: '🎬', mov: '🎬', avi: '🎬', mkv: '🎬',
    mp3: '🎵', wav: '🎵', flac: '🎵', ogg: '🎵',
    zip: '📦', rar: '📦', '7z': '📦', tar: '📦', gz: '📦',
    js: '⚡', ts: '⚡', py: '🐍', rs: '🦀', go: '🐹',
    json: '📋', xml: '📋', csv: '📋', yaml: '📋', yml: '📋',
    md: '📝', txt: '📝', html: '🌐', css: '🎨',
  };
  return extMap[ext] || '📄';
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

export function formatDate(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch { return ''; }
}

export function basenameOf(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tiff', 'tif']);

export function isImageFile(name: string, mime?: string): boolean {
  if (mime?.startsWith('image/')) return true;
  const ext = name.split('.').pop()?.toLowerCase() || '';
  return IMAGE_EXTS.has(ext);
}

export function FileThumbnail({ file }: { file: FileRecord }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!isImageFile(file.name, file.mime_type) || !file.content_cas) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    (async () => {
      try {
        // Falls back to a server download+cache on a local CAS miss (the
        // file's metadata synced here but its blob never did) — same fix as
        // Studio/Canvas. A caller that hasn't been updated to pass `did`
        // just gets an empty owner on that fallback path, which 404s same
        // as before rather than downloading — never worse than the old
        // behavior, just not improved for that caller yet.
        const bytes = await getFileBytes({
          contentCas: file.content_cas!,
          mimeType: file.mime_type ?? '',
          did: file.did ?? '',
          sizeBytes: file.size_bytes,
        });
        if (!cancelled) {
          const blob = new Blob([bytes as BlobPart], { type: file.mime_type || 'image/jpeg' });
          objectUrl = URL.createObjectURL(blob);
          setSrc(objectUrl);
        }
      } catch (e) {
        console.error('Failed to load blob from OPFS CAS:', e);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file.content_cas, file.mime_type, file.name, file.did]);

  if (src) {
    return (
      <img
        src={src}
        alt={file.name}
        style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '6px', display: 'block' }}
        onError={() => setSrc(null)}
      />
    );
  }
  return <>{getFileIcon(file.name, file.mime_type)}</>;
}
