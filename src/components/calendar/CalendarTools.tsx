'use client';

/** The calendar's tools bar: add by typing, search, find a time, tasks, and trash and history. */
import { startingCalendar } from '@/lib/calendar/default-calendar';
import { useMemo, useState } from 'react';
import Modal from './Modal';
import Icon from '@/components/app-shell/Icon';
import Choices from '@/components/app-shell/Choices';
import { slotMain } from '@/lib/calendar/calendar-palette';
import { parseQuickAdd, type QuickAdd } from '@/lib/calendar/quick-add';
import { freeSlots } from '@/lib/calendar/conflicts';
import { downloadIcs } from '@/lib/calendar/ics';
import { readHistory, readTrash, removeFromTrash, TRASH_DAYS, type TrashEntry } from '@/lib/calendar/local-history';
import { calendarLabel, type CalendarInfo } from '@/lib/calendar/calendar-list';
import { fromGqlEvent, gridIdOf, isHolidayEventId, type MergedCalendarEvent } from '@/lib/calendar/merged-event';
import { calendarEvents } from '@/lib/calendar/graphql-calendar-client';
import { nameFor } from '@/lib/app-shell/names';

type Tool = 'search' | 'find' | 'tasks' | 'history' | null;

const stamp = (iso: string, allDay?: boolean) =>
  new Date(iso).toLocaleString(undefined, allDay ? { dateStyle: 'medium' } : { dateStyle: 'medium', timeStyle: 'short' });

/** "Lunch with raj tomorrow 1pm": opens the new-schedule form filled in. */
export function QuickAddBox({ onDraft }: { onDraft: (draft: QuickAdd) => void }) {
  const [text, setText] = useState('');
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const draft = parseQuickAdd(text);
    if (!draft) return;
    setText('');
    onDraft(draft);
  };
  return (
    <form className="cal-quick" onSubmit={add}>
      <Icon name="plus" size={16} />
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Lunch with Raj tomorrow 1pm" aria-label="Add by typing" data-testid="quick-add" />
      {text.trim() && <button type="submit" className="cal-btn-primary">Add</button>}
    </form>
  );
}

export default function CalendarTools({
  did,
  token,
  events,
  calendars,
  onDraft,
  onOpen,
  onAddTask,
  onSetDone,
  onRestore,
}: {
  did: string;
  token: string;
  events: MergedCalendarEvent[];
  calendars: CalendarInfo[];
  /** Opens the new-schedule form filled in. */
  onDraft: (draft: QuickAdd) => void;
  onOpen: (event: MergedCalendarEvent) => void;
  onAddTask: (title: string, day: string, calendarId: string) => Promise<void>;
  onSetDone: (event: MergedCalendarEvent, done: boolean) => Promise<void>;
  onRestore: (entry: TrashEntry) => Promise<void>;
}) {
  const [tool, setTool] = useState<Tool>(null);
  const writable = calendars.filter((c) => c.canAdd);

  return (
    <div className="cal-tools">
      <div className="cal-tool-buttons">
        <button type="button" className="cal-tool" onClick={() => setTool('search')} data-testid="tool-search"><Icon name="search" size={16} strokeWidth={1.8} /> Search schedules</button>
        <button type="button" className="cal-tool" onClick={() => setTool('find')} data-testid="tool-find"><Icon name="clock" size={16} strokeWidth={1.8} /> Find a time</button>
        <button type="button" className="cal-tool" onClick={() => setTool('tasks')} data-testid="tool-tasks"><Icon name="check-square" size={16} strokeWidth={1.8} /> Tasks</button>
        <button type="button" className="cal-tool" onClick={() => downloadIcs(events.filter((e) => !isHolidayEventId(e.id)), 'PRZMA calendar')} data-testid="tool-export"><Icon name="download" size={16} strokeWidth={1.8} /> Export</button>
        <button type="button" className="cal-tool" onClick={() => setTool('history')} data-testid="tool-history"><Icon name="history" size={16} strokeWidth={1.8} /> Trash and history</button>
      </div>

      {tool === 'search' && <SearchModal token={token} events={events} calendars={calendars} onOpen={(e) => { setTool(null); onOpen(e); }} onClose={() => setTool(null)} />}
      {tool === 'find' && <FindTimeModal events={events} calendars={calendars} onDraft={(d) => { setTool(null); onDraft(d); }} onClose={() => setTool(null)} />}
      {tool === 'tasks' && <TasksModal events={events} calendars={writable} onAddTask={onAddTask} onSetDone={onSetDone} onClose={() => setTool(null)} />}
      {tool === 'history' && <HistoryModal did={did} calendars={calendars} onRestore={onRestore} onClose={() => setTool(null)} />}
    </div>
  );
}

function SearchModal({ token, events, calendars, onOpen, onClose }: { token: string; events: MergedCalendarEvent[]; calendars: CalendarInfo[]; onOpen: (e: MergedCalendarEvent) => void; onClose: () => void }) {
  const [words, setWords] = useState('');
  const [calendarIds, setCalendarIds] = useState<string[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [older, setOlder] = useState<MergedCalendarEvent[]>([]);
  const [olderState, setOlderState] = useState<'' | 'loading' | 'done'>('');

  /** The screen holds about three months back; this reads the two years before that. */
  const loadOlder = async () => {
    setOlderState('loading');
    const found: MergedCalendarEvent[] = [];
    const day = 86400000;
    const end = Date.now() - 90 * day;
    for (const c of calendars) {
      for (let i = 0; i < 2; i++) {
        try {
          const rows = await calendarEvents(c.calendarId, new Date(end - (i + 1) * 365 * day).toISOString(), new Date(end - i * 365 * day).toISOString(), token);
          found.push(...rows.filter((r) => r.kind !== 'holiday').map((r) => fromGqlEvent(r, 'individual')));
        } catch (err) {
          console.warn('older schedules could not be read:', err);
        }
      }
    }
    setOlder(found);
    setOlderState('done');
  };

  const results = useMemo(() => {
    const terms = words.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0 && !from && !to && calendarIds.length === 0) return [];
    const seen = new Set<string>();
    return [...older, ...events]
      .filter((e) => {
        if (calendarIds.length > 0 && !calendarIds.includes(e.calendar_id ?? '')) return false;
        const day = e.start_at.slice(0, 10);
        if ((from && day < from) || (to && day > to)) return false;
        const hay = [e.title, e.location, e.description, e.notes, e.my_note, nameFor(e.created_by)].join(' ').toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
        const key = gridIdOf(e);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => b.start_at.localeCompare(a.start_at))
      .slice(0, 100);
  }, [words, calendarIds, from, to, events, older]);

  return (
    <Modal title="Search schedules" onClose={onClose}>
      <div className="cal-form">
        <label className="cal-field">
          <span>Words</span>
          <input autoFocus value={words} onChange={(e) => setWords(e.target.value)} placeholder="Title, place, notes or person" data-testid="search-words" />
        </label>
        <div className="cal-form-row">
          <label className="cal-field"><span>From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="cal-field"><span>To</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <Choices label="Calendars (none ticked means all)" multiple testId="search-calendars" options={calendars.map((c) => ({ value: c.calendarId, label: calendarLabel(c), dot: slotMain(c.slot) }))} value={calendarIds} onChange={setCalendarIds} />
        {olderState !== 'done' && (
          <button type="button" className="cal-btn-secondary" onClick={() => void loadOlder()} disabled={olderState === 'loading'}>
            {olderState === 'loading' ? 'Reading older schedules…' : 'Include older schedules'}
          </button>
        )}
        <ul className="cal-rows" data-testid="search-results">
          {results.map((e) => (
            <li key={gridIdOf(e)}>
              <button type="button" className="cal-row" onClick={() => onOpen(e)}>
                <strong>{e.title}</strong>
                <span>{stamp(e.start_at, e.all_day)}{e.location ? ` · ${e.location}` : ''}</span>
              </button>
            </li>
          ))}
        </ul>
        {results.length === 0 && <p className="oli-hint">{words || from || to || calendarIds.length ? 'Nothing matches.' : 'Type a word to search.'}</p>}
      </div>
    </Modal>
  );
}

function FindTimeModal({ events, calendars, onDraft, onClose }: { events: MergedCalendarEvent[]; calendars: CalendarInfo[]; onDraft: (d: QuickAdd) => void; onClose: () => void }) {
  /** Only people who shared a calendar with me can be checked. */
  const people = [...new Set(calendars.filter((c) => !c.owned).map((c) => c.ownerDid))];
  const [chosen, setChosen] = useState<string[]>([]);
  const [minutes, setMinutes] = useState(60);
  const [hours, setHours] = useState('9-18');
  const [dayStart, dayEnd] = hours.split('-').map(Number);
  const [weekends, setWeekends] = useState(false);

  const slots = useMemo(() => {
    const ids = new Set(calendars.filter((c) => c.owned || chosen.includes(c.ownerDid)).map((c) => c.calendarId));
    return freeSlots(events.filter((e) => e.calendar_id && ids.has(e.calendar_id)), { minutes, days: 14, dayStart, dayEnd, weekends });
  }, [events, calendars, chosen, minutes, dayStart, dayEnd, weekends]);

  const use = (slot: { from: number; to: number }) =>
    onDraft({
      title: '',
      start: new Date(slot.from),
      end: new Date(slot.to),
      allDay: false,
      guests: chosen.map((d) => d.replace(/^did:przma:/, '')),
      location: '',
      repeat: '',
    });

  return (
    <Modal title="Find a time" onClose={onClose}>
      <div className="cal-form">
        {people.length > 0 ? (
          <Choices label="With" multiple testId="find-people" options={people.map((p) => ({ value: p, label: nameFor(p) }))} value={chosen} onChange={setChosen} />
        ) : (
          <p className="oli-hint">Only your own schedules are checked. To include someone, ask them to share their calendar with you.</p>
        )}
        <Choices
          label="Length"
          testId="find-length"
          options={[
            { value: '30', label: '30 minutes' },
            { value: '60', label: '1 hour' },
            { value: '90', label: '1½ hours' },
            { value: '120', label: '2 hours' },
          ]}
          value={String(minutes)}
          onChange={(v) => setMinutes(Number(v))}
        />
        <Choices
          label="Time of day"
          testId="find-hours"
          options={[
            { value: '9-18', label: 'Working day (9–18)' },
            { value: '9-12', label: 'Morning (9–12)' },
            { value: '12-17', label: 'Afternoon (12–17)' },
            { value: '17-21', label: 'Evening (17–21)' },
            { value: '7-22', label: 'Any time (7–22)' },
          ]}
          value={hours}
          onChange={setHours}
        />
        <label className="cal-checkbox"><input type="checkbox" checked={weekends} onChange={(e) => setWeekends(e.target.checked)} /><span>Include weekends</span></label>
        <ul className="cal-rows" data-testid="free-slots">
          {slots.map((s) => (
            <li key={s.from}>
              <button type="button" className="cal-row" onClick={() => use(s)}>
                <strong>{new Date(s.from).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</strong>
                <span>{new Date(s.from).toLocaleTimeString(undefined, { timeStyle: 'short' })} – {new Date(s.to).toLocaleTimeString(undefined, { timeStyle: 'short' })}</span>
              </button>
            </li>
          ))}
        </ul>
        {slots.length === 0 && <p className="oli-hint">No free time in the next two weeks with these settings.</p>}
        <p className="oli-hint">Based on the calendars you can see. All-day entries are not counted.</p>
      </div>
    </Modal>
  );
}

function TasksModal({ events, calendars, onAddTask, onSetDone, onClose }: { events: MergedCalendarEvent[]; calendars: CalendarInfo[]; onAddTask: (title: string, day: string, calendarId: string) => Promise<void>; onSetDone: (e: MergedCalendarEvent, done: boolean) => Promise<void>; onClose: () => void }) {
  const today = new Date().toLocaleDateString('en-CA');
  const [title, setTitle] = useState('');
  const [day, setDay] = useState(today);
  const [calendarId, setCalendarId] = useState(startingCalendar(calendars)?.calendarId ?? '');
  const [error, setError] = useState<string | null>(null);
  const tasks = events.filter((e) => e.event_type === 'task').sort((a, b) => Number(!!a.done) - Number(!!b.done) || a.start_at.localeCompare(b.start_at));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !calendarId) return;
    const name = title.trim();
    setTitle('');
    setError(null);
    try {
      await onAddTask(name, day || today, calendarId);
    } catch (err) {
      setTitle(name);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal title="Tasks" onClose={onClose}>
      <form className="cal-form" onSubmit={submit}>
        <div className="cal-form-row">
          <label className="cal-field"><span>Task</span><input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Pay rent" data-testid="task-title" /></label>
          <label className="cal-field"><span>Due</span><input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></label>
        </div>
        {calendars.length > 1 && (
          <Choices label="Calendar" testId="task-calendar" options={calendars.map((c) => ({ value: c.calendarId, label: calendarLabel(c), dot: slotMain(c.slot) }))} value={calendarId} onChange={setCalendarId} />
        )}
        <button type="submit" className="cal-btn-primary" disabled={!title.trim() || !calendarId}>Add task</button>
        {error && <p className="cal-error" role="alert">{error}</p>}
        <ul className="cal-rows" data-testid="task-list">
          {tasks.map((t) => (
            <li key={gridIdOf(t)}>
              <label className={`cal-row cal-task${t.done ? ' is-done' : ''}`}>
                <input type="checkbox" checked={!!t.done} disabled={t.is_recurring || t.my_role === 'viewer'} onChange={(e) => void onSetDone(t, e.target.checked).catch((err) => setError(err instanceof Error ? err.message : String(err)))} />
                <strong>{t.title}</strong>
                <span>{stamp(t.start_at, true)}{!t.done && new Date(t.end_at).getTime() < Date.now() ? ' · overdue' : ''}{t.is_recurring ? ' · repeats' : ''}</span>
              </label>
            </li>
          ))}
        </ul>
        {tasks.length === 0 && <p className="oli-hint">No tasks yet.</p>}
      </form>
    </Modal>
  );
}

function HistoryModal({ did, calendars, onRestore, onClose }: { did: string; calendars: CalendarInfo[]; onRestore: (entry: TrashEntry) => Promise<void>; onClose: () => void }) {
  const [trash, setTrash] = useState(() => readTrash(did));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const history = readHistory(did);

  const restore = async (entry: TrashEntry) => {
    setBusy(entry.key);
    setError(null);
    try {
      await onRestore(entry);
      removeFromTrash(did, entry.key);
      setTrash(readTrash(did));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title="Trash & history" onClose={onClose}>
      <div className="cal-form">
        <h4>Trash</h4>
        <p className="oli-hint">Cancelled schedules are kept on this device for {TRASH_DAYS} days. Restoring adds a new copy and invites the guests again.</p>
        <ul className="cal-rows" data-testid="trash-list">
          {trash.map((t) => (
            <li key={t.key} className="cal-row">
              <strong>{t.title}</strong>
              <span>Cancelled {stamp(new Date(t.at).toISOString())} · {calendars.find((c) => c.calendarId === t.calendarId)?.name ?? 'calendar'}</span>
              <button type="button" className="cal-btn-secondary" onClick={() => void restore(t)} disabled={busy !== null}>{busy === t.key ? 'Restoring…' : 'Restore'}</button>
            </li>
          ))}
        </ul>
        {trash.length === 0 && <p className="oli-hint">The trash is empty.</p>}
        {error && <p className="cal-error" role="alert">{error}</p>}
        <h4>What you did on this device</h4>
        <ul className="cal-rows">
          {history.map((h, i) => (
            <li key={`${h.at}-${i}`} className="cal-row">
              <strong>{h.action}: {h.title}</strong>
              <span>{stamp(new Date(h.at).toISOString())}</span>
            </li>
          ))}
        </ul>
        {history.length === 0 && <p className="oli-hint">Nothing yet.</p>}
      </div>
    </Modal>
  );
}
