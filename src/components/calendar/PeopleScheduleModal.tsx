'use client';

/**
 * Schedule something with other people, in one step: the schedule is made and everyone is invited, and each person's
 * answer (Going / Maybe / Not going) then shows on it. Choose people, whole circles, or both; one person or many.
 */
import { useEffect, useState } from 'react';
import Modal from './Modal';
import Choices from '@/components/app-shell/Choices';
import { slotMain } from '@/lib/calendar/calendar-palette';
import '@/components/commons/commons.css'; // the chips
import { listContacts, lookupUser, contactLabel, type Contact } from '@/lib/backend/people';
import { listCircleMembers, listMyCircles, type Circle } from '@/lib/backend/circles';
import { DEFAULT_REMINDER } from '@/lib/calendar/reminders';
import { startingCalendar } from '@/lib/calendar/default-calendar';
import { calendarLabel, type CalendarInfo } from '@/lib/calendar/calendar-list';
import type { CreateEventInput } from '@/lib/calendar/calendar-client';

const LENGTHS = [15, 30, 45, 60, 90, 120];
const MOST_PEOPLE = 100;
const pad = (n: number) => String(n).padStart(2, '0');
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export default function PeopleScheduleModal({
  calendars,
  did,
  token,
  onSubmit,
  onClose,
}: {
  calendars: CalendarInfo[];
  did: string;
  token: string;
  /** Makes the schedule and invites these people; says what happened. */
  onSubmit: (input: CreateEventInput, calendarId: string, guests: string[]) => Promise<string>;
  onClose: () => void;
}) {
  const soon = new Date(Date.now() + 3600_000);
  soon.setMinutes(0, 0, 0);
  const [title, setTitle] = useState('');
  const [start, setStart] = useState(local(soon));
  const [length, setLength] = useState(30);
  const [where, setWhere] = useState('');
  const [calendarId, setCalendarId] = useState(startingCalendar(calendars)?.calendarId ?? '');
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<string[]>([]); // nicknames of chosen contacts
  const [circleIds, setCircleIds] = useState<string[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [circles, setCircles] = useState<Circle[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listContacts(token).then(setContacts).catch(() => undefined);
    void listMyCircles(token).then(setCircles).catch(() => undefined);
  }, [token]);

  const nick = (c: Contact) => (c.contactDid ?? '').replace(/^did:przma:/, '');
  const toggle = <T,>(list: T[], item: T): T[] => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) return setError('Give the schedule a title.');
    if (!calendarId) return setError('There is no calendar you can add schedules to.');
    const from = new Date(start);
    if (Number.isNaN(from.getTime())) return setError('Choose when it starts.');
    const names = [...new Set([...picked, ...typed.split(/[\s,;]+/).map((n) => n.trim().replace(/^@/, '')).filter(Boolean)].map((n) => n.toLowerCase()))];
    if (names.length === 0 && circleIds.length === 0) return setError('Choose who it is with: a person, several people, or a circle.');

    setBusy(true);
    try {
      const guests = new Set<string>();
      for (const n of names) {
        const person = await lookupUser(n, token);
        if (!person?.did) throw new Error(`No one is called “${n}”.`);
        guests.add(person.did);
      }
      for (const id of circleIds) for (const m of await listCircleMembers(id, token)) if (m.memberDid) guests.add(m.memberDid);
      guests.delete(did);
      if (guests.size === 0) throw new Error('There is no one else to invite. Choose someone other than yourself.');
      if (guests.size > MOST_PEOPLE) throw new Error(`That is more than ${MOST_PEOPLE} people. Choose fewer, or a smaller circle.`);
      await onSubmit(
        {
          title: title.trim(),
          start_at: from.toISOString(),
          end_at: new Date(from.getTime() + length * 60_000).toISOString(),
          all_day: false,
          event_type: 'meeting',
          reminders: [DEFAULT_REMINDER],
          ...(where.trim() ? { location: where.trim() } : {}),
        },
        calendarId,
        [...guests]
      );
      onClose();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="Schedule with people" onClose={onClose}>
      <form className="cal-form" onSubmit={submit} data-testid="people-schedule">
        <p className="oli-hint">Everyone you choose is invited, and you will see who is coming.</p>
        <label className="cal-field">
          <span>Title</span>
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is it about?" data-testid="ps-title" />
        </label>

        <div className="cal-field">
          <span>Who is it with?</span>
          {contacts.length > 0 && (
            <div className="commons-kinds" role="group" aria-label="Your contacts">
              {contacts.slice(0, 16).map((c) => (
                <button key={c.contactDid} type="button" className={`commons-kind${picked.includes(nick(c)) ? ' active' : ''}`} aria-pressed={picked.includes(nick(c))} onClick={() => setPicked((cur) => toggle(cur, nick(c)))} data-testid="ps-contact">
                  {contactLabel(c)}
                </button>
              ))}
            </div>
          )}
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Add someone by nickname, or several separated by spaces" data-testid="ps-people" />
        </div>

        {circles.length > 0 && (
          <div className="cal-field">
            <span>Or a whole circle</span>
            <div className="commons-kinds" role="group" aria-label="Your circles">
              {circles.map((c) => (
                <button key={c.circleId} type="button" className={`commons-kind${circleIds.includes(c.circleId ?? '') ? ' active' : ''}`} aria-pressed={circleIds.includes(c.circleId ?? '')} onClick={() => setCircleIds((cur) => toggle(cur, c.circleId ?? ''))} data-testid="ps-circle">
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="cal-form-row">
          <label className="cal-field">
            <span>Starts</span>
            <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} data-testid="ps-start" />
          </label>
        </div>
        <Choices
          label="Length"
          testId="ps-length"
          options={LENGTHS.map((m) => ({ value: String(m), label: m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours` }))}
          value={String(length)}
          onChange={(v) => setLength(Number(v))}
        />
        <Choices label="Calendar" testId="ps-calendar" options={calendars.map((c) => ({ value: c.calendarId, label: calendarLabel(c), dot: slotMain(c.slot) }))} value={calendarId} onChange={setCalendarId} />
        <label className="cal-field">
          <span>Where (optional)</span>
          <input value={where} onChange={(e) => setWhere(e.target.value)} placeholder="A place, or a link" />
        </label>

        {error && <p className="cal-error" role="alert" data-testid="ps-error">⚠ {error}</p>}
        <div className="cal-form-actions">
          <button type="button" className="cal-btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="cal-btn-primary" disabled={busy} data-testid="ps-go">
            {busy ? 'Scheduling…' : 'Schedule and invite'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
