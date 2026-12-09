'use client';

import { useState } from 'react';
import { SLOTS } from '@/lib/calendar/calendar-palette';
import Modal from './Modal';

/** Makes another calendar of my own (a separate timeline I can share). */
export default function NewCalendarModal({
  onCreate,
  onClose,
}: {
  onCreate: (name: string, color: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(SLOTS[1].main);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(name.trim(), color);
      onClose();
    } catch (err) {
      setError(`Could not create the calendar: ${err instanceof Error ? err.message : String(err)}`);
      setBusy(false);
    }
  }

  return (
    <Modal title="New calendar" onClose={onClose}>
      <form className="cal-form" onSubmit={submit}>
        <label className="cal-field">
          <span>Name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Work, Family, Gym" data-testid="calendar-new-name" />
        </label>
        <div className="cal-field">
          <span>Colour</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="radiogroup" aria-label="Colour">
            {SLOTS.map((s) => (
              <button
                key={s.key}
                type="button"
                role="radio"
                aria-checked={color === s.main}
                aria-label={s.main}
                onClick={() => setColor(s.main)}
                style={{ width: 28, height: 28, borderRadius: '50%', background: s.main, border: color === s.main ? '3px solid var(--oli-text)' : '2px solid transparent', cursor: 'pointer' }}
              />
            ))}
          </div>
        </div>
        {error && <p className="cal-error" role="alert">⚠ {error}</p>}
        <div className="cal-form-actions">
          <button type="button" className="cal-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cal-btn-primary" disabled={busy || !name.trim()} data-testid="calendar-new-create">
            {busy ? 'Creating…' : 'Create calendar'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
