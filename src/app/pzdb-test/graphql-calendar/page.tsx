'use client';

import { useState } from 'react';
import { useAuth } from '@/lib/app-shell/AuthContext';
import { myCalendars, createCalendar, createEvent, calendarEvents, type GqlCalendar, type GqlCalendarEvent } from '@/lib/calendar/graphql-calendar-client';
import { GraphQLError } from '@/lib/calendar/graphql-client';

/**
 * Live test harness for the pulled LanceDB-backed calendar backend's
 * GraphQL API (D:\przma_code\przma_backend, port 4205 locally) — NOT
 * our own REST backend. Uses the real session token from useAuth, not
 * a mock, since that backend has no mock-auth bypass at all.
 */
export default function GraphQLCalendarTestPage() {
  const { session } = useAuth();
  const [log, setLog] = useState<string[]>([]);
  const [calendars, setCalendars] = useState<GqlCalendar[]>([]);
  const [events, setEvents] = useState<GqlCalendarEvent[]>([]);

  const append = (line: string) => setLog((prev) => [...prev, line]);

  const run = async (label: string, fn: () => Promise<void>) => {
    append(`→ ${label}...`);
    try {
      await fn();
      append(`✓ ${label} succeeded`);
    } catch (err) {
      if (err instanceof GraphQLError) {
        append(`✗ ${label} failed: GraphQL error(s): ${err.errors.map((e) => e.message).join(', ')}`);
      } else {
        append(`✗ ${label} failed: ${String(err)}`);
      }
    }
  };

  if (!session) return <p style={{ padding: 24 }}>Log in first (this page needs a real session token).</p>;

  return (
    <div style={{ padding: 24, fontFamily: 'system-ui' }}>
      <h2>GraphQL Calendar Backend — Live Test</h2>
      <p style={{ fontSize: 12, opacity: 0.6 }}>
        Target: {process.env.NEXT_PUBLIC_GRAPHQL_CALENDAR_BACKEND || 'http://localhost:4205'} · did: {session.did}
      </p>

      <div style={{ display: 'flex', gap: 8, margin: '12px 0', flexWrap: 'wrap' }}>
        <button
          onClick={() =>
            run('myCalendars', async () => {
              const result = await myCalendars(session.token);
              setCalendars(result);
              append(`  got ${result.length} calendar(s): ${result.map((c) => c.name).join(', ')}`);
            })
          }
        >
          1. List my calendars
        </button>

        <button
          onClick={() =>
            run('createCalendar', async () => {
              const result = await createCalendar({ name: 'GraphQL Test Calendar', calendarType: 'personal' }, session.token);
              append(`  created calendarId=${result.calendarId}`);
            })
          }
        >
          2. Create a calendar
        </button>

        <button
          onClick={() =>
            run('createEvent', async () => {
              if (calendars.length === 0) throw new Error('list calendars first');
              const calendarId = calendars[0].calendarId;
              const now = new Date();
              const result = await createEvent(
                calendarId,
                {
                  title: 'GraphQL test event',
                  startsAt: now.toISOString(),
                  endsAt: new Date(now.getTime() + 3600000).toISOString(),
                },
                session.token
              );
              append(`  created eventId=${result.eventId} on calendar ${calendarId}`);
            })
          }
        >
          3. Create an event (on calendars[0])
        </button>

        <button
          onClick={() =>
            run('calendarEvents', async () => {
              if (calendars.length === 0) throw new Error('list calendars first');
              const calendarId = calendars[0].calendarId;
              const from = new Date(Date.now() - 86400000 * 30).toISOString();
              const to = new Date(Date.now() + 86400000 * 30).toISOString();
              const result = await calendarEvents(calendarId, from, to, session.token);
              setEvents(result);
              append(`  got ${result.length} event(s)/occurrence(s)`);
            })
          }
        >
          4. List events (±30 days)
        </button>
      </div>

      <h3>Log</h3>
      <pre style={{ background: '#111', color: '#0f0', padding: 12, borderRadius: 6, fontSize: 12, whiteSpace: 'pre-wrap' }}>
        {log.join('\n') || '(nothing yet — click a button above)'}
      </pre>

      {events.length > 0 && (
        <>
          <h3>Events</h3>
          <pre style={{ fontSize: 11 }}>{JSON.stringify(events, null, 2)}</pre>
        </>
      )}
    </div>
  );
}
