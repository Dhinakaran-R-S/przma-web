import { useState, useEffect } from 'react';

export interface FileRecord {
  id: string;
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
    (async () => {
      try {
        const tauri = (window as any).__TAURI__;
        const bytes: Uint8Array = await tauri.core.invoke('read_local_blob', { cas: file.content_cas });
        if (!cancelled) {
          const blob = new Blob([bytes as any], { type: file.mime_type || 'image/jpeg' });
          setSrc(URL.createObjectURL(blob));
        }
      } catch (e) {
        console.error('Failed to load local blob:', e);
      }
    })();
    return () => { cancelled = true; };
  }, [file.content_cas]);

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
