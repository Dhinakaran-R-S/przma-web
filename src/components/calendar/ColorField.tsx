'use client';

/** A color: quick swatches, the browser's picker, and a box for an exact code such as #2B6CB0. */
import { useEffect, useState } from 'react';
import { SLOTS } from '@/lib/calendar/calendar-palette';

export const HEX = /^#[0-9a-fA-F]{6}$/;

export default function ColorField({ value, onChange, label = 'Color' }: { value: string; onChange: (hex: string) => void; label?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);

  const typed = (raw: string) => {
    const next = `#${raw.replace(/[^0-9a-fA-F]/g, '').slice(0, 6)}`;
    setText(next);
    if (HEX.test(next)) onChange(next.toLowerCase());
  };

  return (
    <div className="cal-field" data-testid="color-field">
      <span>{label}</span>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="radiogroup" aria-label={label}>
          {SLOTS.map((s) => (
            <button
              key={s.key}
              type="button"
              role="radio"
              aria-checked={value.toLowerCase() === s.main.toLowerCase()}
              aria-label={s.main}
              onClick={() => onChange(s.main)}
              style={{ width: 26, height: 26, borderRadius: '50%', background: s.main, border: value.toLowerCase() === s.main.toLowerCase() ? '3px solid var(--oli-text)' : '2px solid transparent', cursor: 'pointer' }}
            />
          ))}
        </div>
        <input type="color" value={HEX.test(value) ? value : '#2b6cb0'} onChange={(e) => onChange(e.target.value)} aria-label={`${label} picker`} style={{ width: 34, height: 30, padding: 0, border: 'none', background: 'none' }} />
        <input
          value={text}
          onChange={(e) => typed(e.target.value)}
          maxLength={7}
          spellCheck={false}
          aria-label={`${label} code`}
          placeholder="#RRGGBB"
          data-testid="color-hex"
          style={{ width: 96, fontFamily: 'monospace' }}
          aria-invalid={!HEX.test(text)}
        />
      </div>
      {!HEX.test(text) && <span className="oli-hint">Six letters or digits after #, for example #2B6CB0.</span>}
    </div>
  );
}
