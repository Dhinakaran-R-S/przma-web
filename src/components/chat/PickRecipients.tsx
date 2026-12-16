'use client';

/** "Send to whom?": tick contacts and circles, or type a username. Used to forward, to share a contact and to send a circle invite. */
import { useEffect, useState } from 'react';
import Modal from '@/components/calendar/Modal';
import Choices from '@/components/app-shell/Choices';
import { contactLabel, listContacts } from '@/lib/backend/people';
import { listThreads, normalizeDid, threadTitle } from '@/lib/backend/chat';
import { listMyCircles } from '@/lib/backend/circles';
import { nameFor } from '@/lib/app-shell/names';
import '@/components/calendar/calendar.css';

export interface Picked {
  dids: string[];
  circleIds: string[];
}

export default function PickRecipients({
  title,
  confirmLabel,
  token,
  multiple = false,
  circles = true,
  typeName = true,
  peopleLabel = 'People',
  exclude = [],
  onConfirm,
  onClose,
}: {
  title: string;
  confirmLabel: string;
  token: string;
  /** Several at once; otherwise choosing one replaces the other. */
  multiple?: boolean;
  /** Circles can be chosen too. */
  circles?: boolean;
  /** A username can be typed for someone who is not listed. */
  typeName?: boolean;
  peopleLabel?: string;
  /** Identifiers and circle ids that must not be offered. */
  exclude?: string[];
  /** Returns text to show before closing, or nothing to close at once. */
  onConfirm: (picked: Picked) => Promise<string | void>;
  onClose: () => void;
}) {
  const [people, setPeople] = useState<{ value: string; label: string }[]>([]);
  const [groups, setGroups] = useState<{ value: string; label: string }[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [dids, setDids] = useState<string[]>([]);
  const [circleIds, setCircleIds] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void Promise.allSettled([listContacts(token), listThreads(token), circles ? listMyCircles(token) : Promise.resolve([])]).then(([c, t, g]) => {
      if (!current) return;
      const found = new Map<string, string>();
      if (c.status === 'fulfilled') for (const x of c.value) if (x.contactDid) found.set(x.contactDid, contactLabel(x));
      if (t.status === 'fulfilled') for (const x of t.value) if (x.kind === 'dm' && x.peerDid && !found.has(x.peerDid)) found.set(x.peerDid, x.title && x.title !== x.peerDid ? threadTitle(x) : nameFor(x.peerDid));
      setPeople([...found].filter(([v]) => !exclude.includes(v)).map(([value, label]) => ({ value, label })));
      if (g.status === 'fulfilled') setGroups(g.value.filter((x) => x.circleId && !exclude.includes(x.circleId)).map((x) => ({ value: x.circleId!, label: x.name ?? 'Circle' })));
      setLoaded(true);
    });
    return () => {
      current = false;
    };
    // `exclude` is read once, when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, circles]);

  const one = (next: string[], before: string[]) => (multiple ? next : next.filter((v) => !before.includes(v)).slice(0, 1));
  function pickPeople(next: string[]) {
    setDids(one(next, dids));
    if (!multiple) {
      setCircleIds([]);
      setTyped('');
    }
  }
  function pickCircles(next: string[]) {
    setCircleIds(one(next, circleIds));
    if (!multiple) {
      setDids([]);
      setTyped('');
    }
  }

  const typedDid = typed.trim() ? normalizeDid(typed.trim().replace(/^@/, '')) : null;
  const picked: Picked = { dids: [...new Set([...(typedDid && (multiple || dids.length === 0) ? [typedDid] : []), ...dids])], circleIds };
  const nothing = picked.dids.length + picked.circleIds.length === 0;

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (typed.trim() && !typedDid) return setError('Enter a username (letters, numbers, . _ - only).');
    if (nothing) return;
    setBusy(true);
    setError(null);
    try {
      const say = await onConfirm(picked);
      if (say) setDone(say);
      else onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      {done ? (
        <>
          <p className="cal-notice" role="status" data-testid="pick-result" style={{ whiteSpace: 'pre-line' }}>{done}</p>
          <div className="cal-form-actions">
            <button type="button" className="cal-btn-primary" onClick={onClose}>Done</button>
          </div>
        </>
      ) : (
        <form className="cal-form" onSubmit={confirm} data-testid="pick-recipients">
          {people.length > 0 && <Choices label={peopleLabel} testId="pick-people" multiple options={people} value={dids} onChange={pickPeople} />}
          {groups.length > 0 && <Choices label="Circles" testId="pick-circles" multiple options={groups} value={circleIds} onChange={pickCircles} />}
          {loaded && people.length === 0 && groups.length === 0 && <p className="oli-hint">Nobody to choose from yet{typeName ? ': type a username below' : ''}.</p>}
          {!loaded && <p className="oli-hint">Loading…</p>}
          {typeName && (
            <label className="cal-field">
              <span>Or a username</span>
              <input value={typed} onChange={(e) => { setTyped(e.target.value); if (!multiple) { setDids([]); setCircleIds([]); } }} placeholder="raj" data-testid="pick-typed" />
            </label>
          )}
          {error && <p className="cal-error" role="alert">⚠ {error}</p>}
          <div className="cal-form-actions">
            <button type="button" className="cal-btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="cal-btn-primary" disabled={busy || nothing} data-testid="pick-confirm">{busy ? 'Sending…' : confirmLabel}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
