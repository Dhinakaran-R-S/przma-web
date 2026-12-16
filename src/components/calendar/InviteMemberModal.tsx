'use client';

import { useState } from 'react';
import { normalizeDid } from '@/lib/backend/chat';
import Modal from './Modal';
import Choices from '@/components/app-shell/Choices';

export type ShareRole = 'viewer' | 'editor';

/** Shares a whole calendar (its timeline) with one person, as a viewer or an editor. */
export default function InviteMemberModal({
  calendarName,
  onInvite,
  onClose,
}: {
  calendarName: string;
  onInvite: (did: string, role: ShareRole) => Promise<void>;
  onClose: () => void;
}) {
  const [who, setWho] = useState('');
  const [role, setRole] = useState<ShareRole>('viewer');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!who.trim()) return;
    // A username is enough, as everywhere else in the app.
    const did = normalizeDid(who);
    if (!did) {
      setError('Enter a username (letters, numbers, . _ - only).');
      return;
    }
    // Closes at once; a refusal is shown at the top of the calendar.
    setSubmitting(true);
    setError(null);
    void onInvite(did, role).catch(() => undefined);
    onClose();
  };

  return (
    <Modal title={`Share “${calendarName}”`} onClose={onClose}>
      <form className="cal-form" onSubmit={handleSubmit}>
        <p className="oli-hint" style={{ marginTop: 0 }}>
          They see this whole calendar on their timeline, not just one event, and are told about it.
        </p>
        <label className="cal-field">
          <span>Username</span>
          <input autoFocus value={who} onChange={(e) => setWho(e.target.value)} placeholder="e.g. bob" data-testid="invite-who" />
        </label>
        <Choices
          label="What they can do"
          testId="invite-role"
          options={[
            { value: 'viewer', label: 'View the calendar' },
            { value: 'editor', label: 'View and add or change schedules' },
          ]}
          value={role}
          onChange={(v) => setRole(v as ShareRole)}
        />
        {error && <p className="cal-error" role="alert">⚠ {error}</p>}
        <div className="cal-form-actions">
          <button type="button" className="cal-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cal-btn-primary" disabled={submitting || !who.trim()} data-testid="invite-send">
            {submitting ? 'Sharing…' : 'Share'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
