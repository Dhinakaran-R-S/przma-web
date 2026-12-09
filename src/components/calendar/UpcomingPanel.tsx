'use client';

import { useEffect, useState } from 'react';
import { myAgenda, myCalendars, type GqlCalendarEvent } from '@/lib/calendar/graphql-calendar-client';

export const UPCOMING_DAYS = 14;

/**
 * Everything coming up on EVERY calendar I can see (the backend's `myAgenda`),
 * including ones others or my circles shared with me, which the grid above does
 * not draw.
 */
export default function UpcomingPanel({ token, changed }: { token: string; changed?: unknown }) {
  const [events, setEvents] = useState<GqlCalendarEvent[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const now = new Date();
        const until = new Date(now.getTime() + UPCOMING_DAYS * 86400000);
        const [agenda, calendars] = await Promise.all([
          myAgenda(now.toISOString(), until.toISOString(), token),
          myCalendars(token),
        ]);
        if (!alive) return;
        setNames(Object.fromEntries(calendars.map((c) => [c.calendarId, c.name])));
        setEvents([...agenda].sort((a, b) => Date.parse(a.occurrenceStart ?? a.startsAt) - Date.parse(b.occurrenceStart ?? b.startsAt)));
      } catch (err) {
        console.warn('upcoming events unavailable:', err); // an extra: the calendar itself still works
      }
    })();
    return () => {
      alive = false;
    };
  }, [token, changed]);

  if (!events) return null;

  return (
    <section style={{ padding: '10px 15px 20px' }} data-testid="upcoming">
      <h2 className="oli-section-title">Next {UPCOMING_DAYS} days</h2>
      {events.length === 0 && <p className="oli-hint">Nothing coming up.</p>}
      {events.map((e) => {
        const start = e.occurrenceStart ?? e.startsAt;
        return (
          <div key={`${e.calendarId}-${e.eventId}-${start}`} className="oli-member-row" data-testid="upcoming-row">
            <span className="oli-member-info">
              <span className="oli-member-name">{e.title}</span>
              <span className="oli-hint">
                {new Date(start).toLocaleString([], e.allDay ? { dateStyle: 'medium' } : { dateStyle: 'medium', timeStyle: 'short' })}
                {names[e.calendarId] ? ` · ${names[e.calendarId]}` : ''}
              </span>
            </span>
          </div>
        );
      })}
    </section>
  );
}
