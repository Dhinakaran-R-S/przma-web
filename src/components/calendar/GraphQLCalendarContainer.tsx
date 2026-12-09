'use client';

import { oneOfEachHoliday } from '@/lib/calendar/holiday-list';
import { useNames } from '@/lib/app-shell/names';
import { useCallback, useEffect, useMemo, useState } from 'react';
import CalendarScreen from './ScheduleXCalendarScreen';
import {
  myCalendars,
  createCalendar,
  calendarEvents,
  createEvent,
  updateEvent,
  cancelEvent,
  shareCalendarWithUser,
  type GqlCalendar,
} from '@/lib/calendar/graphql-calendar-client';
import { GraphQLError } from '@/lib/calendar/graphql-client';
import { useBackendSubscription } from '@/lib/backend/useBackendSubscription';
import { fromGqlEvent, fromGqlHoliday, isHolidayEventId, type MergedCalendarEvent } from '@/lib/calendar/merged-event';
import { toCalendarInfos } from '@/lib/calendar/calendar-list';
import type { CreateEventInput } from '@/lib/calendar/calendar-client';
import { noteAction } from '@/lib/note-action';
import UpcomingPanel from './UpcomingPanel';

/** How much is loaded around today (the backend allows at most 400 days in one request). */
const DAYS_BACK = 90;
const DAYS_AHEAD = 300;
/** Live feeds are one connection each, so only this many calendars are followed live; the rest refresh on a timer. */
const LIVE_CALENDARS = 6;
const POLL_MS = 60_000;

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
    setEvents([...events, ...holidayRows.map(fromGqlHoliday)]);
  }, [token, did]);

  useEffect(() => {
    refresh()
      .then(() => setStatus('ready'))
      .catch((err) => {
        console.warn('GraphQL calendar refresh failed', err);
        setStatus('error');
      });
  }, [refresh]);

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
          description: input.description,
          location: input.location,
          ...(input.reminders ? { reminders: input.reminders } : {}),
          ...(input.recurrence ? { recurrence: input.recurrence } : {}),
        },
        token
      );
      noteAction(did, 'Create', `Added event "${input.title}"`, 'Event');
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

  const calendarOf = (eventId: string): string => {
    const existing = events.find((e) => e.id === eventId);
    if (!existing?.calendar_id) throw new Error('unknown event');
    return existing.calendar_id;
  };

  const onUpdate = async (eventId: string, input: { start_at: string; end_at: string }) => {
    if (isHolidayEventId(eventId)) throw new Error('holidays are read-only');
    const existing = events.find((e) => e.id === eventId);
    if (!existing) throw new Error('unknown event');
    if (existing.my_role === 'viewer') throw new Error('you can only view this calendar');
    if (existing.is_recurring) {
      setEvents((cur) => [...cur]); // puts the dragged date back where it was
      setConflictError('One date of a repeating event cannot be moved on its own. Open it to edit the event, or skip that date and add a new one.');
      return;
    }
    try {
      setConflictError(null);
      await updateEvent(calendarOf(eventId), eventId, { startsAt: input.start_at, endsAt: input.end_at }, token);
      noteAction(did, 'Update', `Moved event "${existing.title}"`, 'Event', eventId);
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
          category: input.event_type && input.event_type !== 'standard' ? input.event_type : '',
          ...(series ? {} : { startsAt: input.start_at, endsAt: input.end_at, allDay: !!input.all_day }),
        },
        token
      );
    } catch (err) {
      setEvents(before);
      setConflictError(`Your changes to “${existing.title}” were not saved: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    noteAction(did, 'Update', `Edited event "${input.title}"`, 'Event', eventId);
    void refresh().catch((err) => console.warn('calendar refresh after editing failed', err));
  };

  const onDelete = async (eventId: string) => {
    if (isHolidayEventId(eventId)) throw new Error('holidays are read-only');
    const title = events.find((e) => e.id === eventId)?.title ?? 'an event';
    const calendarId = calendarOf(eventId);
    const before = events;
    setEvents((cur) => cur.filter((e) => e.id !== eventId)); // gone from the grid now
    try {
      await cancelEvent(calendarId, eventId, token);
    } catch (err) {
      setEvents(before); // the backend refused: it comes back
      throw err;
    }
    noteAction(did, 'Delete', `Cancelled event "${title}"`, 'Event', eventId);
    void refresh().catch((err) => console.warn('calendar refresh after cancelling failed', err));
  };

  const onShare = async (calendarId: string, userDid: string, role: 'viewer' | 'editor') => {
    try {
      setConflictError(null);
      await shareCalendarWithUser(calendarId, userDid, role, token);
      const name = calendars.find((c) => c.calendarId === calendarId)?.name ?? 'a calendar';
      noteAction(did, 'Share', `Shared calendar "${name}" with ${userDid.replace(/^did:przma:/, '')}`, 'Calendar');
      say(`Shared “${name}” with ${userDid.replace(/^did:przma:/, '')} (${role === 'editor' ? 'can edit' : 'view only'}).`);
      void refresh().catch((err) => console.warn('calendar refresh after sharing failed', err)); // the window closes now
    } catch (err) {
      setConflictError(err instanceof GraphQLError ? err.message : String(err));
      throw err;
    }
  };

  const onNewCalendar = async (name: string, color: string) => {
    try {
      setConflictError(null);
      const made = await createCalendar({ name, color, calendarType: 'personal' }, token);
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
        onDelete={onDelete}
        onShare={onShare}
        onNewCalendar={onNewCalendar}
        liveNote={note}
        conflictError={conflictError}
        invites={{ token, did, onChanged: onRemoteChange }}
      />
      {status === 'ready' && <UpcomingPanel token={token} changed={events} />}
    </div>
  );
}
