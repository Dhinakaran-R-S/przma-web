'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Crop (drag rectangle), rotate (90° steps), and basic filters
 * (brightness/contrast/grayscale) on a bitmap — composited with the canvas
 * 2D API. All state (crop rect, rotation, filter values) is normalized
 * against the image's natural pixel size, not the display size, so Save
 * always exports at full resolution regardless of how large the preview box
 * was rendered.
 */

const DISPLAY_MAX = 460; // preview box max dimension, px
const HANDLE = 10;

type Rect = { x: number; y: number; w: number; h: number }; // display-space px

export default function ImageEditor({
  bytes,
  mimeType,
  onSave,
  onCancel,
}: {
  bytes: Uint8Array;
  mimeType: string;
  onSave: (bytes: Uint8Array, mimeType: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [rotation, setRotation] = useState(0); // 0 | 90 | 180 | 270
  const [brightness, setBrightness] = useState(1);
  const [contrast, setContrast] = useState(1);
  const [grayscale, setGrayscale] = useState(false);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ mode: 'move' | 'resize'; startX: number; startY: number; orig: Rect } | null>(null);

  useEffect(() => {
    const blob = new Blob([bytes as BlobPart], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => setImg(image);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [bytes, mimeType]);

  // Display-space dimensions of the (rotated) image, fit inside DISPLAY_MAX.
  const display = useMemo(() => {
    if (!img) return { w: 0, h: 0, scale: 1 };
    const rotated90 = rotation === 90 || rotation === 270;
    const natW = rotated90 ? img.naturalHeight : img.naturalWidth;
    const natH = rotated90 ? img.naturalWidth : img.naturalHeight;
    const scale = Math.min(DISPLAY_MAX / natW, DISPLAY_MAX / natH, 1);
    return { w: natW * scale, h: natH * scale, scale };
  }, [img, rotation]);

  useEffect(() => {
    if (display.w > 0) setCrop({ x: 0, y: 0, w: display.w, h: display.h });
  }, [display.w, display.h]);

  const filterCss = `brightness(${brightness}) contrast(${contrast}) grayscale(${grayscale ? 100 : 0}%)`;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !img || display.w === 0) return;
    canvas.width = display.w;
    canvas.height = display.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.filter = filterCss;
    ctx.save();
    ctx.translate(display.w / 2, display.h / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    const rotated90 = rotation === 90 || rotation === 270;
    const drawW = (rotated90 ? display.h : display.w);
    const drawH = (rotated90 ? display.w : display.h);
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }, [img, display, rotation, filterCss]);

  const onPointerDown = (e: React.PointerEvent, mode: 'move' | 'resize') => {
    if (!crop) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { mode, startX: e.clientX, startY: e.clientY, orig: crop };
    e.stopPropagation();
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current || !crop) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    const { orig, mode } = dragRef.current;
    if (mode === 'move') {
      setCrop({
        ...orig,
        x: Math.max(0, Math.min(display.w - orig.w, orig.x + dx)),
        y: Math.max(0, Math.min(display.h - orig.h, orig.y + dy)),
      });
    } else {
      setCrop({
        x: orig.x,
        y: orig.y,
        w: Math.max(20, Math.min(display.w - orig.x, orig.w + dx)),
        h: Math.max(20, Math.min(display.h - orig.y, orig.h + dy)),
      });
    }
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  const resetCrop = () => setCrop({ x: 0, y: 0, w: display.w, h: display.h });

  const handleSave = async () => {
    if (!img || !crop) return;
    setSaving(true);
    try {
      const rotated90 = rotation === 90 || rotation === 270;
      const natW = rotated90 ? img.naturalHeight : img.naturalWidth;
      const natH = rotated90 ? img.naturalWidth : img.naturalHeight;
      const scale = natW / display.w;

      // Render rotated+filtered full-resolution image to an offscreen canvas.
      const full = document.createElement('canvas');
      full.width = natW;
      full.height = natH;
      const fctx = full.getContext('2d')!;
      fctx.filter = filterCss;
      fctx.save();
      fctx.translate(natW / 2, natH / 2);
      fctx.rotate((rotation * Math.PI) / 180);
      const dW = rotated90 ? natH : natW;
      const dH = rotated90 ? natW : natH;
      fctx.drawImage(img, -dW / 2, -dH / 2, dW, dH);
      fctx.restore();

      // Crop, in full-resolution pixels.
      const cropX = crop.x * scale;
      const cropY = crop.y * scale;
      const cropW = crop.w * scale;
      const cropH = crop.h * scale;
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(cropW));
      out.height = Math.max(1, Math.round(cropH));
      const octx = out.getContext('2d')!;
      octx.drawImage(full, cropX, cropY, cropW, cropH, 0, 0, out.width, out.height);

      const outMime = ['image/png', 'image/jpeg', 'image/webp'].includes(mimeType) ? mimeType : 'image/png';
      const outBlob: Blob = await new Promise((resolve, reject) =>
        out.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), outMime, 0.92)
      );
      const buf = new Uint8Array(await outBlob.arrayBuffer());
      await onSave(buf, outMime);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="studio-editor">
      <div
        className="studio-image-stage"
        style={{ width: display.w || DISPLAY_MAX, height: display.h || DISPLAY_MAX }}
      >
        <canvas ref={canvasRef} className="studio-image-canvas" />
        {crop && (
          <div
            className="studio-crop-rect"
            style={{ left: crop.x, top: crop.y, width: crop.w, height: crop.h }}
            onPointerDown={(e) => onPointerDown(e, 'move')}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          >
            <div
              className="studio-crop-handle"
              style={{ right: -HANDLE / 2, bottom: -HANDLE / 2, width: HANDLE, height: HANDLE }}
              onPointerDown={(e) => onPointerDown(e, 'resize')}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
            />
          </div>
        )}
      </div>

      <div className="studio-controls">
        <div className="studio-control-row">
          <button type="button" onClick={() => setRotation((r) => (r + 270) % 360)}>⟲ Rotate</button>
          <button type="button" onClick={() => setRotation((r) => (r + 90) % 360)}>⟳ Rotate</button>
          <button type="button" onClick={resetCrop}>Reset crop</button>
        </div>
        <label className="studio-slider-row">
          Brightness
          <input type="range" min={0.3} max={1.8} step={0.02} value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} />
        </label>
        <label className="studio-slider-row">
          Contrast
          <input type="range" min={0.3} max={1.8} step={0.02} value={contrast} onChange={(e) => setContrast(Number(e.target.value))} />
        </label>
        <label className="studio-slider-row">
          <input type="checkbox" checked={grayscale} onChange={(e) => setGrayscale(e.target.checked)} />
          Grayscale
        </label>

        <div className="studio-actions">
          <button type="button" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="button" className="studio-save-btn" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save as new version'}
          </button>
        </div>
      </div>
    </div>
  );
}
