'use client';

import { setBackendTypes, toScheduleType } from '@/lib/calendar/schedule-types';
import { oneOfEachHoliday } from '@/lib/calendar/holiday-list';
import { nameFor, useNames } from '@/lib/app-shell/names';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addHistory, addToTrash, type TrashEntry } from '@/lib/calendar/local-history';
import { TASK_DONE } from '@/lib/calendar/extras';
import { listInvites } from '@/lib/backend/calendar-invites';
import CalendarScreen from './ScheduleXCalendarScreen';
import {
  myCalendars,
  createCalendar,
  calendarEvents,
  createEvent,
  updateEvent,
  cancelEvent,
  shareCalendarWithUser,
  type CalendarEventInput,
  type GqlCalendar,
  scheduleTypes,
} from '@/lib/calendar/graphql-calendar-client';
import { GraphQLError } from '@/lib/calendar/graphql-client';
import { useBackendSubscription } from '@/lib/backend/useBackendSubscription';
import { fromGqlEvent, fromGqlHoliday, isHolidayEventId, type MergedCalendarEvent } from '@/lib/calendar/merged-event';
import { toCalendarInfos } from '@/lib/calendar/calendar-list';
import type { CreateEventInput } from '@/lib/calendar/calendar-client';
import { noteAction } from '@/lib/note-action';
import { inviteToEvent } from '@/lib/backend/calendar-invites';
import UpcomingPanel from './UpcomingPanel';

/** How much is loaded around today (the backend allows at most 400 days in one request). */
const DAYS_BACK = 90;
const DAYS_AHEAD = 300;
/** Live feeds are one connection each, so only this many calendars are followed live; the rest refresh on a timer. */
const LIVE_CALENDARS = 6;
const POLL_MS = 60_000;
/** How long a cancelled schedule waits for "Undo" before the backend is told. */
const UNDO_MS = 8_000;

/** A loaded schedule as the backend takes it, for putting it back as it was. */
function asInput(e: MergedCalendarEvent): CalendarEventInput {
  const r = e.recurrence;
  return {
    title: e.title,
    location: e.location ?? '',
    description: e.description ?? '',
    notes: e.notes ?? '',
    reminders: e.reminders ?? [],
    category: e.done ? TASK_DONE : e.event_type !== 'standard' ? e.event_type : '',
    scheduleType: toScheduleType(e.event_type),
    startsAt: (e.is_recurring && e.series_start) || e.start_at,
    endsAt: (e.is_recurring && e.series_end) || e.end_at,
    allDay: !!e.all_day,
    ...(r
      ? {
          recurrence: {
            freq: r.freq,
            interval: r.interval,
            ...(r.byDay ? { byDay: r.byDay } : {}),
            ...(r.count ? { count: r.count } : {}),
            ...(r.until ? { until: r.until } : {}),
            ...(r.exdates ? { exdates: r.exdates } : {}),
          },
        }
      : {}),
  };
}

/** Listens for changes to one calendar (renders nothing). */
function CalendarLive({ calendarId, token, onChange }: { calendarId: string; token: string; onChange: () => void }) {
  useBackendSubscription('calendarUpdated', { calendarId }, onChange, token);
  return null;
}

/**
 * The calendar screen on the backend's GraphQL calendar API.
 *
 * Every calendar the person can see is on the timeline: their own, and those other people
 * shared with them (the backend lists a shared calendar among "my calendars" at once, with
 * the person's role on it). Events can be added to any calendar they may write to; a calendar
 * they own can be shared, as a whole, with another person as viewer or editor.
 *
 * Live updates: the first few calendars are followed through the backend's `calendarUpdated`
 * feed, and everything refreshes once a minute as well. Our own writes refetch directly.
 */
export default function GraphQLCalendarContainer({ did, token }: { did: string; token: string }) {
  const [calendars, setCalendars] = useState<GqlCalendar[]>([]);
  const [events, setEvents] = useState<MergedCalendarEvent[]>([]);
  const [status, setStatus] = useState('loading');
  const [conflictError, setConflictError] = useState<string | null>(null);
  /** A short confirmation at the top of the calendar ("Shared …"). */
  const [note, setNote] = useState<string | null>(null);
  const say = useCallback((text: string) => {
    setNote(text);
    setTimeout(() => setNote((cur) => (cur === text ? null : cur)), 4000);
  }, []);

  const names = useNames(calendars.map((c) => c.ownerDid), token);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const infos = useMemo(() => toCalendarInfos(calendars, did), [calendars, did, names]);

  const [undo, setUndo] = useState<{ label: string; run: () => void } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const offerUndo = useCallback((label: string, run: () => void) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({
      label,
      run: () => {
        setUndo(null);
        run();
      },
    });
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  }, []);
  /** Cancellations waiting for "Undo": hidden on screen, not yet sent. */
  const waiting = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => void }>());

  // Leaving the screen sends what is still waiting.
  useEffect(() => {
    const pending = waiting.current;
    const flush = () => {
      for (const w of [...pending.values()]) {
        clearTimeout(w.timer);
        w.send();
      }
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  const refresh = useCallback(async () => {
    const mine = await myCalendars(token);
    setCalendars(mine);
    const list = toCalendarInfos(mine, did);

    const from = new Date(Date.now() - DAYS_BACK * 86400000).toISOString();
    const to = new Date(Date.now() + DAYS_AHEAD * 86400000).toISOString();

    // One calendar failing must not blank the others.
    const perCalendar = await Promise.all(
      list.map(async (c) => {
        try {
          const rows = await calendarEvents(c.calendarId, from, to, token);
          return rows.map((row) => ({ row, source: c.type === 'family' ? ('family' as const) : ('individual' as const) }));
        } catch (err) {
          console.warn(`calendar "${c.name}" could not be read:`, err);
          return [];
        }
      })
    );

    // Each calendar's answer already carries its region's holidays, so they are not asked for again, and each is shown once.
    const all = perCalendar.flat();
    const events = all.filter(({ row }) => row.kind !== 'holiday').map(({ row, source }) => fromGqlEvent(row, source));
    const holidayRows = oneOfEachHoliday(all.filter(({ row }) => row.kind === 'holiday').map(({ row }) => row));
    setEvents([...events.filter((e) => !waiting.current.has(e.id)), ...holidayRows.map(fromGqlHoliday)]);
  }, [token, did]);

  useEffect(() => {
    refresh()
      .then(() => setStatus('ready'))
      .catch((err) => {
        console.warn('GraphQL calendar refresh failed', err);
        setStatus('error');
      });
  }, [refresh]);

  // The kinds of schedule the form offers. Until they arrive (or if they cannot be read) the built-in list is used.
  useEffect(() => {
    Promise.resolve(scheduleTypes(token))
      .then(setBackendTypes)
      .catch((err) => console.warn('schedule types could not be read', err));
  }, [token]);

  // Someone else (or another tab) changed a calendar: pull the fresh view.
  const onRemoteChange = useCallback(() => {
    refresh().catch((err) => console.warn('GraphQL calendar live refresh failed', err));
  }, [refresh]);

  useEffect(() => {
    const timer = setInterval(onRemoteChange, POLL_MS);
    return () => clearInterval(timer);
  }, [onRemoteChange]);

  const onCreate = async (input: CreateEventInput, calendarId: string) => {
    setConflictError(null);
    const info = infos.find((c) => c.calendarId === calendarId);
    // On the grid right away, as "pending"; the backend's own copy replaces it when it answers.
    const pendingId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setEvents((cur) => [
      ...cur,
      {
        id: pendingId,
        source: info?.type === 'family' ? 'family' : 'individual',
        title: input.title,
        start_at: input.start_at,
        end_at: input.end_at,
        all_day: !!input.all_day,
        event_type: input.event_type ?? 'standard',
        created_by: did,
        calendar_id: calendarId,
        my_role: info?.role ?? 'owner',
        location: input.location ?? '',
        description: input.description ?? '',
        reminders: input.reminders ?? [],
      },
    ]);
    try {
      const made = await createEvent(
        calendarId,
        {
          title: input.title,
          startsAt: input.start_at,
          endsAt: input.end_at,
          allDay: input.all_day,
          // The type picker has no matching field in this backend, so it is kept in `category`.
          category: input.event_type !== 'standard' ? input.event_type : undefined,
          ...(toScheduleType(input.event_type) !== 'other' ? { scheduleType: toScheduleType(input.event_type) } : {}),
          description: input.description,
          location: input.location,
          ...(input.reminders ? { reminders: input.reminders } : {}),
          ...(input.recurrence ? { recurrence: input.recurrence } : {}),
        },
        token
      );
      noteAction(did, 'Create', `Added schedule "${input.title}"`, 'Event');
      addHistory(did, 'Added', input.title);
      setEvents((cur) => {
        const rest = cur.filter((e) => e.id !== pendingId && e.id !== made?.eventId);
        return made?.eventId ? [...rest, fromGqlEvent(made, info?.type === 'family' ? 'family' : 'individual')] : rest;
      });
      void refresh().catch((err) => console.warn('calendar refresh after adding an event failed', err));
    } catch (err) {
      setEvents((cur) => cur.filter((e) => e.id !== pendingId)); // the backend refused: it comes off the grid again
      setConflictError(`Could not add “${input.title}”: ${err instanceof GraphQLError ? err.message : err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  };

  /** Makes a schedule and invites people to it in one go; says what happened. */
  const onScheduleWith = async (input: CreateEventInput, calendarId: string, guests: string[]): Promise<string> => {
    setConflictError(null);
    const made = await createEvent(
      calendarId,
      {
        title: input.title,
        startsAt: input.start_at,
        endsAt: input.end_at,
        allDay: !!input.all_day,
        category: input.event_type && input.event_type !== 'standard' ? input.event_type : undefined,
        ...(toScheduleType(input.event_type) !== 'other' ? { scheduleType: toScheduleType(input.event_type) } : {}),
        description: input.description,
        location: input.location,
        reminders: input.reminders,
        ...(input.recurrence ? { recurrence: input.recurrence } : {}),
      },
      token
    );
    if (!made?.eventId) throw new Error('The schedule could not be made.');
    let invited = 0;
    try {
      invited = (await inviteToEvent(calendarId, made.eventId, guests, token)).length;
    } catch (err) {
      void refresh();
      const failed = new Error(`“${input.title}” was added, but the invitations were not sent: ${err instanceof Error ? err.message : String(err)}`);
      failed.name = 'AddedNotInvited'; // the form closes, so pressing again cannot add it twice
      setConflictError(failed.message);
      throw failed;
    }
    addHistory(did, 'Added', input.title);
    noteAction(did, 'Create', `Scheduled "${input.title}" with ${invited} ${invited === 1 ? 'person' : 'people'}`, 'Event');
    say(`Scheduled “${input.title}” and invited ${invited} ${invited === 1 ? 'person' : 'people'}. Their answers will show on the schedule.`);
    void refresh().catch(() => undefined);
    return `invited ${invited}`;
  };

  const calendarOf = (eventId: string): string => {
    const existing = events.find((e) => e.id === eventId);
    if (!existing?.calendar_id) throw new Error('unknown event');
    return existing.calendar_id;
  };

  /** Writes a schedule's earlier values again ("Undo"). */
  const putBack = async (before: MergedCalendarEvent, values: CalendarEventInput) => {
    try {
      await updateEvent(before.calendar_id!, before.id, values, token);
      addHistory(did, 'Restored', before.title);
    } catch (err) {
      setConflictError(`Could not undo: ${err instanceof Error ? err.message : String(err)}`);
    }
    await refresh().catch(() => undefined);
  };

  const onUpdate = async (eventId: string, input: { start_at: string; end_at: string }) => {
    if (isHolidayEventId(eventId)) throw new Error('holidays are read-only');
    const existing = events.find((e) => e.id === eventId);
    if (!existing) throw new Error('unknown event');
    if (existing.my_role === 'viewer') throw new Error('you can only view this calendar');
    if (existing.is_recurring) {
      setEvents((cur) => [...cur]); // puts the dragged date back where it was
      setConflictError('One date of a repeating schedule cannot be moved on its own. Open it to edit the schedule, or skip that date and add a new one.');
      return;
    }
    try {
      setConflictError(null);
      await updateEvent(calendarOf(eventId), eventId, { startsAt: input.start_at, endsAt: input.end_at }, token);
      noteAction(did, 'Update', `Moved schedule "${existing.title}"`, 'Event', eventId);
      addHistory(did, 'Moved', existing.title);
      offerUndo(`Moved “${existing.title}”.`, () => void putBack(existing, { startsAt: existing.start_at, endsAt: existing.end_at }));
      setEvents((cur) => cur.map((e) => (e.id === eventId ? { ...e, start_at: input.start_at, end_at: input.end_at } : e)));
      void refresh().catch((err) => console.warn('calendar refresh after a move failed', err));
    } catch (err) {
      setConflictError(err instanceof GraphQLError ? err.message : String(err));
      throw err;
    }
  };

  const onEdit = async (eventId: string, input: CreateEventInput) => {
    const existing = events.find((e) => e.id === eventId);
    if (!existing) throw new Error('unknown event');
    const calendarId = calendarOf(eventId);
    const before = events;
    setConflictError(null);
    const series = !!existing.is_recurring; // its dates stay as they are
    const changed = {
      title: input.title,
      location: input.location ?? '',
      description: input.description ?? '',
      reminders: input.reminders ?? [],
      event_type: input.event_type ?? 'standard',
      ...(series ? {} : { start_at: input.start_at, end_at: input.end_at, all_day: !!input.all_day }),
    };
    setEvents((cur) => cur.map((e) => (e.id === eventId ? { ...e, ...changed } : e))); // on screen now
    try {
      await updateEvent(
        calendarId,
        eventId,
        {
          title: input.title,
          location: input.location ?? '',
          description: input.description ?? '',
          reminders: input.reminders ?? [],
          category: existing.done && input.event_type === 'task' ? TASK_DONE : input.event_type && input.event_type !== 'standard' ? input.event_type : '',
          scheduleType: toScheduleType(input.event_type),
          ...(series ? {} : { startsAt: input.start_at, endsAt: input.end_at, allDay: !!input.all_day }),
        },
        token
      );
    } catch (err) {
      setEvents(before);
      setConflictError(`Your changes to “${existing.title}” were not saved: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    noteAction(did, 'Update', `Edited schedule "${input.title}"`, 'Event', eventId);
    addHistory(did, 'Changed', input.title);
    const { startsAt, endsAt, allDay, recurrence: _rule, ...words } = asInput(existing);
    offerUndo(`Saved “${input.title}”.`, () => void putBack(existing, series ? words : { ...words, startsAt, endsAt, allDay }));
    void refresh().catch((err) => console.warn('calendar refresh after editing failed', err));
  };

  /** Takes it off the screen at once; the backend is told after the "Undo" time has passed. */
  const onDelete = async (eventId: string) => {
    if (isHolidayEventId(eventId)) throw new Error('holidays are read-only');
    const existing = events.find((e) => e.id === eventId);
    if (!existing?.calendar_id) throw new Error('unknown event');
    if (waiting.current.has(eventId)) return;
    const calendarId = existing.calendar_id;
    setConflictError(null);
    setEvents((cur) => cur.filter((e) => e.id !== eventId));
    // Read now, while the schedule still exists, so a restore can invite them again.
    const guests = listInvites(calendarId, eventId, token)
      .then((list) => list.map((i) => i.inviteeDid).filter((d): d is string => !!d && d !== did))
      .catch(() => [] as string[]);

    const send = () => {
      const w = waiting.current.get(eventId);
      if (!w) return;
      void (async () => {
        try {
          await cancelEvent(calendarId, eventId, token);
          addToTrash(did, { key: `${eventId}-${Date.now()}`, at: Date.now(), calendarId, title: existing.title, input: asInput(existing), guests: await guests });
          addHistory(did, 'Cancelled', existing.title);
          noteAction(did, 'Delete', `Cancelled schedule "${existing.title}"`, 'Event', eventId);
        } catch (err) {
          setConflictError(`“${existing.title}” was not cancelled: ${err instanceof Error ? err.message : String(err)}`);
        }
        waiting.current.delete(eventId);
        await refresh().catch((err) => console.warn('calendar refresh after cancelling failed', err));
      })();
    };
    waiting.current.set(eventId, { timer: setTimeout(send, UNDO_MS), send });
    offerUndo(`Cancelled “${existing.title}”${existing.is_recurring ? ' (all its dates)' : ''}.`, () => {
      const w = waiting.current.get(eventId);
      if (!w) return;
      clearTimeout(w.timer);
      waiting.current.delete(eventId);
      void refresh().catch(() => undefined);
    });
  };

  const onAddTask = async (title: string, day: string, calendarId: string) => {
    await createEvent(calendarId, { title, startsAt: new Date(`${day}T00:00`).toISOString(), endsAt: new Date(`${day}T23:59`).toISOString(), allDay: true, category: 'task', scheduleType: 'task' }, token);
    addHistory(did, 'Added', title);
    await refresh();
  };

  const onSetDone = async (task: MergedCalendarEvent, done: boolean) => {
    setEvents((cur) => cur.map((e) => (e.id === task.id ? { ...e, done } : e)));
    try {
      await updateEvent(task.calendar_id!, task.id, { category: done ? TASK_DONE : 'task' }, token);
    } finally {
      await refresh().catch(() => undefined);
    }
  };

  const onRestore = async (entry: TrashEntry) => {
    const made = await createEvent(entry.calendarId, entry.input, token);
    addHistory(did, 'Restored', entry.title);
    if (entry.guests.length && made?.eventId) {
      await inviteToEvent(entry.calendarId, made.eventId, entry.guests, token).catch((err) =>
        setConflictError(`“${entry.title}” is back, but the guests were not invited again: ${err instanceof Error ? err.message : String(err)}`)
      );
    }
    await refresh();
  };

  const onShare = async (calendarId: string, userDid: string, role: 'viewer' | 'editor') => {
    try {
      setConflictError(null);
      await shareCalendarWithUser(calendarId, userDid, role, token);
      const name = calendars.find((c) => c.calendarId === calendarId)?.name ?? 'a calendar';
      noteAction(did, 'Share', `Shared calendar "${name}" with ${nameFor(userDid)}`, 'Calendar');
      say(`Shared “${name}” with ${nameFor(userDid)} (${role === 'editor' ? 'can edit' : 'view only'}).`);
      void refresh().catch((err) => console.warn('calendar refresh after sharing failed', err)); // the window closes now
    } catch (err) {
      setConflictError(err instanceof GraphQLError ? err.message : String(err));
      throw err;
    }
  };

  const onNewCalendar = async (name: string, color: string, kind = 'personal') => {
    try {
      setConflictError(null);
      const made = await createCalendar({ name, color, calendarType: kind }, token);
      noteAction(did, 'Create', `Created calendar "${name}"`, 'Calendar');
      if (made?.calendarId) setCalendars((cur) => [...cur.filter((c) => c.calendarId !== made.calendarId), made]); // in the strip now
      void refresh().catch((err) => console.warn('calendar refresh after creating a calendar failed', err));
    } catch (err) {
      setConflictError(err instanceof GraphQLError ? err.message : String(err));
      throw err;
    }
  };

  return (
    <div data-testid="graphql-calendar-status" data-status={status}>
      {infos.slice(0, LIVE_CALENDARS).map((c) => (
        <CalendarLive key={c.calendarId} calendarId={c.calendarId} token={token} onChange={onRemoteChange} />
      ))}
      <CalendarScreen
        did={did}
        events={events}
        calendars={infos}
        onCreate={onCreate}
        onUpdate={onUpdate}
        onEdit={onEdit}
        onScheduleWith={onScheduleWith}
        onDelete={onDelete}
        onShare={onShare}
        onNewCalendar={onNewCalendar}
        liveNote={note}
        conflictError={conflictError}
        invites={{ token, did, onChanged: onRemoteChange }}
        tools={{ onAddTask, onSetDone, onRestore }}
        undo={undo}
      />
      {status === 'ready' && <UpcomingPanel token={token} changed={events} />}
    </div>
  );
}
