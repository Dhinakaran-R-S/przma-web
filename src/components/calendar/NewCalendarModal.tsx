'use client';

import { useState } from 'react';
import { SLOTS } from '@/lib/calendar/calendar-palette';
import ColorField from './ColorField';
import Modal from './Modal';
import Choices from '@/components/app-shell/Choices';

const KINDS = [
  { value: 'personal', label: 'Personal' },
  { value: 'family', label: 'Family' },
  { value: 'friends', label: 'Friends' },
  { value: 'business', label: 'Business' },
  { value: 'school', label: 'School' },
];

/** Makes another calendar of my own (a separate timeline I can share). */
export default function NewCalendarModal({
  onCreate,
  onClose,
}: {
  onCreate: (name: string, color: string, kind?: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(SLOTS[1].main);
  const [kind, setKind] = useState('personal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(name.trim(), color, kind);
      onClose();
    } catch (err) {
      setError(`Could not create the calendar: ${err instanceof Error ? err.message : String(err)}`);
      setBusy(false);
    }
  }

  return (
    <Modal title="Calendar" onClose={onClose}>
      <form className="cal-form" onSubmit={submit}>
        <label className="cal-field">
          <span>Name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Work, Family, Gym" data-testid="calendar-new-name" />
        </label>
        <Choices label="Kind" testId="calendar-new-kind" options={KINDS} value={kind} onChange={setKind} />
        <ColorField value={color} onChange={setColor} />
        {error && <p className="cal-error" role="alert">⚠ {error}</p>}
        <div className="cal-form-actions">
          <button type="button" className="cal-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cal-btn-primary" disabled={busy || !name.trim()} data-testid="calendar-new-create">
            {busy ? 'Saving…' : 'Save calendar'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
