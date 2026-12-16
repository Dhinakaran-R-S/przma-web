'use client';

/**
 * A file's thumbnail. A picture shows itself, a video shows its first frame, and every other kind gets a colored tile with its
 * type (PDF, DOC, ZIP…), so a list of files can be told apart at a glance. Previews are fetched only when the row scrolls into view,
 * a few at a time, and only for files small enough to be worth it.
 */
import { useEffect, useRef, useState } from 'react';
import './file-tile.css';

type Kind = 'image' | 'video' | 'audio' | 'pdf' | 'doc' | 'sheet' | 'slides' | 'archive' | 'code' | 'text' | 'other';

const EXT: Record<string, Kind> = {
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image', avif: 'image',
  mp4: 'video', mov: 'video', webm: 'video', mkv: 'video', avi: 'video', m4v: 'video',
  mp3: 'audio', wav: 'audio', flac: 'audio', ogg: 'audio', m4a: 'audio', aac: 'audio',
  pdf: 'pdf', doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc',
  xls: 'sheet', xlsx: 'sheet', csv: 'sheet', ods: 'sheet', ppt: 'slides', pptx: 'slides', odp: 'slides', key: 'slides',
  zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive', gz: 'archive',
  js: 'code', ts: 'code', tsx: 'code', jsx: 'code', py: 'code', rs: 'code', go: 'code', java: 'code', json: 'code', xml: 'code', html: 'code', css: 'code', yml: 'code', yaml: 'code',
  txt: 'text', md: 'text', log: 'text',
};

export function kindOfFile(name: string, mime?: string | null): Kind {
  const m = mime ?? '';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return EXT[(name.split('.').pop() ?? '').toLowerCase()] ?? 'other';
}

const TONE: Record<Kind, [string, string]> = {
  image: ['#4c9be8', '#2563c9'], video: ['#a07be6', '#6d3fd1'], audio: ['#e8618c', '#c2306a'], pdf: ['#f0605a', '#c62828'],
  doc: ['#5b8def', '#2f5fcf'], sheet: ['#4cbf7a', '#23894f'], slides: ['#f2994a', '#d4571b'], archive: ['#f1b92b', '#b8820a'],
  code: ['#64748b', '#334155'], text: ['#94a3b8', '#64748b'], other: ['#8b95a5', '#5b6676'],
};

const label = (name: string, kind: Kind) => {
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : '';
  return ext && ext.length <= 4 ? ext : kind === 'other' ? 'FILE' : kind.slice(0, 4).toUpperCase();
};

/** Biggest sizes worth fetching just to draw a small preview. */
const LIMIT: Partial<Record<Kind, number>> = { image: 6_000_000, video: 30_000_000 };

// A few previews at a time, and each remembered for the visit.
const cache = new Map<string, string | null>();
let running = 0;
const waiting: (() => void)[] = [];
const MAX_AT_ONCE = 3;
function turn<T>(job: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const go = () => {
      running++;
      job().then(resolve, reject).finally(() => {
        running--;
        waiting.shift()?.();
      });
    };
    if (running < MAX_AT_ONCE) go();
    else waiting.push(go);
  });
}

async function firstFrame(blob: Blob): Promise<string | null> {
  const url = URL.createObjectURL(blob);
  try {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.src = url;
    await new Promise<void>((ok, bad) => {
      v.onloadeddata = () => ok();
      v.onerror = () => bad(new Error('not a video this browser can read'));
      setTimeout(() => bad(new Error('timed out')), 8000);
    });
    v.currentTime = Math.min(1, (v.duration || 1) / 10);
    await new Promise<void>((ok) => {
      v.onseeked = () => ok();
      setTimeout(ok, 3000);
    });
    const canvas = document.createElement('canvas');
    const w = 160;
    canvas.width = w;
    canvas.height = Math.max(1, Math.round((w * (v.videoHeight || 90)) / (v.videoWidth || 160)));
    canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height);
    const out = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.8));
    return out ? URL.createObjectURL(out) : null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function FileTile({
  name,
  mime,
  size,
  cacheKey,
  load,
}: {
  name: string;
  mime?: string | null;
  size?: number | null;
  /** Names this file for the cache (its content hash and owner). */
  cacheKey: string;
  /** Fetches the file's bytes. Called only for pictures and videos small enough, and only once the tile is on screen. */
  load?: () => Promise<Blob>;
}) {
  const kind = kindOfFile(name, mime);
  const [src, setSrc] = useState<string | null>(cache.get(cacheKey) ?? null);
  const box = useRef<HTMLSpanElement>(null);
  const [from, to] = TONE[kind];

  useEffect(() => {
    if (src || !load || cache.get(cacheKey) === null) return;
    const cap = LIMIT[kind];
    if (!cap || (size != null && size > cap)) return;
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return; // no way to know it is visible: keep the tile
    let alive = true;
    const watcher = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      watcher.disconnect();
      void turn(async () => {
        try {
          const blob = await load();
          const url = kind === 'video' ? await firstFrame(blob) : URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: mime || 'image/*' }));
          cache.set(cacheKey, url);
          if (alive) setSrc(url);
        } catch {
          cache.set(cacheKey, null); // the tile stays; not asked again this visit
        }
      });
    }, { rootMargin: '120px' });
    watcher.observe(el);
    return () => {
      alive = false;
      watcher.disconnect();
    };
  }, [cacheKey, kind, load, mime, size, src]);

  return (
    <span ref={box} className="file-tile" data-kind={kind} style={{ background: src ? '#000' : `linear-gradient(140deg, ${from}, ${to})` }}>
      {src ? <img src={src} alt="" onError={() => { cache.set(cacheKey, null); setSrc(null); }} /> : <span className="file-tile-label">{label(name, kind)}</span>}
    </span>
  );
}
