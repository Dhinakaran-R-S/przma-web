'use client';

import { useEffect, useRef, useState } from 'react';
import { encodeWav } from '@/lib/pzdb/wav-encode';

const STAGE_W = 460;
const STAGE_H = 120;

/**
 * Waveform + drag handles to pick [start, end], "Play selection" to preview,
 * "Save" slices the decoded PCM directly (no OfflineAudioContext render
 * needed — trimming is just a subarray copy) and re-encodes to WAV. WAV
 * rather than the original codec because the browser has no built-in
 * MP3/AAC encoder — see wav-encode.ts.
 */
export default function AudioEditor({
  bytes,
  onSave,
  onCancel,
}: {
  bytes: Uint8Array;
  mimeType: string;
  onSave: (bytes: Uint8Array, mimeType: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null);
  const [start, setStart] = useState(0); // fraction 0..1
  const [end, setEnd] = useState(1);
  const [saving, setSaving] = useState(false);
  const [playing, setPlaying] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const dragRef = useRef<'start' | 'end' | null>(null);

  useEffect(() => {
    const ctx = new AudioContext();
    audioCtxRef.current = ctx;
    // decodeAudioData detaches the buffer it's given — slice() so `bytes`
    // (owned by the caller) is never mutated out from under it.
    ctx.decodeAudioData(bytes.slice().buffer).then(setBuffer).catch((err) => console.error('AudioEditor: decode failed', err));
    return () => {
      sourceRef.current?.stop();
      ctx.close();
    };
  }, [bytes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !buffer) return;
    canvas.width = STAGE_W;
    canvas.height = STAGE_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, STAGE_W, STAGE_H);
    const data = buffer.getChannelData(0);
    const step = Math.ceil(data.length / STAGE_W);
    ctx.fillStyle = 'rgba(120, 160, 255, 0.8)';
    for (let x = 0; x < STAGE_W; x++) {
      let min = 1, max = -1;
      const from = x * step;
      const to = Math.min(data.length, from + step);
      for (let i = from; i < to; i++) {
        const v = data[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const y1 = ((1 - max) / 2) * STAGE_H;
      const y2 = ((1 - min) / 2) * STAGE_H;
      ctx.fillRect(x, y1, 1, Math.max(1, y2 - y1));
    }
  }, [buffer]);

  const onStageDown = (e: React.PointerEvent) => {
    const rect = (e.target as HTMLElement).closest('.studio-audio-stage')!.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    dragRef.current = Math.abs(frac - start) < Math.abs(frac - end) ? 'start' : 'end';
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onStageMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const rect = (e.target as HTMLElement).closest('.studio-audio-stage')!.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    if (dragRef.current === 'start') setStart(Math.min(frac, end - 0.01));
    else setEnd(Math.max(frac, start + 0.01));
  };

  const onStageUp = () => {
    dragRef.current = null;
  };

  const playSelection = () => {
    if (!buffer || !audioCtxRef.current) return;
    sourceRef.current?.stop();
    const ctx = audioCtxRef.current;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const offset = start * buffer.duration;
    const dur = (end - start) * buffer.duration;
    src.start(0, offset, dur);
    src.onended = () => setPlaying(false);
    sourceRef.current = src;
    setPlaying(true);
  };

  const stopPreview = () => {
    sourceRef.current?.stop();
    setPlaying(false);
  };

  const handleSave = async () => {
    if (!buffer) return;
    setSaving(true);
    try {
      const startFrame = Math.floor(start * buffer.length);
      const endFrame = Math.floor(end * buffer.length);
      const frameCount = Math.max(1, endFrame - startFrame);
      const trimmed = audioCtxRef.current!.createBuffer(buffer.numberOfChannels, frameCount, buffer.sampleRate);
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        trimmed.copyToChannel(buffer.getChannelData(c).subarray(startFrame, endFrame), c);
      }
      const wav = encodeWav(trimmed);
      await onSave(wav, 'audio/wav');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="studio-editor">
      <div
        className="studio-audio-stage"
        onPointerDown={onStageDown}
        onPointerMove={onStageMove}
        onPointerUp={onStageUp}
      >
        <canvas ref={canvasRef} className="studio-audio-canvas" />
        <div className="studio-audio-dim" style={{ left: 0, width: `${start * 100}%` }} />
        <div className="studio-audio-dim" style={{ left: `${end * 100}%`, right: 0, width: 'auto' }} />
        <div className="studio-audio-handle" style={{ left: `${start * 100}%` }} />
        <div className="studio-audio-handle" style={{ left: `${end * 100}%` }} />
      </div>

      <div className="studio-controls">
        <div className="studio-control-row">
          <button type="button" onClick={playing ? stopPreview : playSelection} disabled={!buffer}>
            {playing ? '■ Stop' : '▶ Play selection'}
          </button>
          <span className="studio-toolbar-status">
            {buffer ? `${(start * buffer.duration).toFixed(2)}s – ${(end * buffer.duration).toFixed(2)}s of ${buffer.duration.toFixed(2)}s` : 'decoding…'}
          </span>
        </div>
        <div className="studio-actions">
          <button type="button" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="button" className="studio-save-btn" onClick={handleSave} disabled={saving || !buffer}>
            {saving ? 'Saving…' : 'Save trimmed as new version'}
          </button>
        </div>
      </div>
    </div>
  );
}
