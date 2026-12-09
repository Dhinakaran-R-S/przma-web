'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Sets an in/out playback range on the video — deliberately NOT a
 * re-encode (see canvas-vault.ts's CanvasItem.trimStart/trimEnd comment):
 * doing a real cut in-browser needs a media transcoder (ffmpeg.wasm-class
 * dependency) this codebase doesn't have. Saving just persists the range;
 * the canvas card then clamps playback to it going forward.
 */
export default function VideoEditor({
  src,
  initialStart,
  initialEnd,
  onSave,
  onCancel,
  onClear,
}: {
  src: string;
  initialStart: number | null;
  initialEnd: number | null;
  onSave: (start: number, end: number) => Promise<void>;
  onCancel: () => void;
  onClear: () => Promise<void>;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(initialStart ?? 0);
  const [end, setEnd] = useState(initialEnd ?? 0);
  const [saving, setSaving] = useState(false);

  const onLoadedMetadata = () => {
    const d = videoRef.current?.duration ?? 0;
    setDuration(d);
    if (initialEnd == null) setEnd(d);
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onTimeUpdate = () => {
      if (v.currentTime >= end) {
        v.pause();
        v.currentTime = start;
      }
    };
    v.addEventListener('timeupdate', onTimeUpdate);
    return () => v.removeEventListener('timeupdate', onTimeUpdate);
  }, [start, end]);

  const previewFrom = (t: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = t;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(start, end);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="studio-editor">
      <video
        ref={videoRef}
        src={src}
        controls
        className="studio-video-el"
        onLoadedMetadata={onLoadedMetadata}
      />

      <div className="studio-controls">
        <label className="studio-slider-row">
          In: {start.toFixed(2)}s
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.05}
            value={start}
            onChange={(e) => {
              const v = Math.min(Number(e.target.value), end - 0.05);
              setStart(v);
              previewFrom(v);
            }}
          />
        </label>
        <label className="studio-slider-row">
          Out: {end.toFixed(2)}s
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.05}
            value={end}
            onChange={(e) => {
              const v = Math.max(Number(e.target.value), start + 0.05);
              setEnd(v);
              previewFrom(v);
            }}
          />
        </label>

        <div className="studio-actions">
          <button type="button" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="button" onClick={onClear} disabled={saving}>Clear trim</button>
          <button type="button" className="studio-save-btn" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save trim range'}
          </button>
        </div>
      </div>
    </div>
  );
}
