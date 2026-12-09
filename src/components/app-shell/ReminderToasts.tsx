'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { myAgenda, type GqlCalendarEvent } from '@/lib/calendar/graphql-calendar-client';
import { announce, dueReminders, markShown, occurrenceKey, onAnnouncement, shownRecently, type Announcement } from '@/lib/calendar/reminders';
import { useChatLive } from '@/lib/app-shell/ChatLiveContext';
import './reminder-toasts.css';

/** How far ahead events are looked up (a reminder can be up to a day before). */
const LOOK_AHEAD_MS = 2 * 86_400_000;
export const AGENDA_REFRESH_MS = 5 * 60_000;
export const CHECK_EVERY_MS = 20_000;
const SHOWN_FOR_MS = 30_000;

/** The browser's own alert, when the person allowed it and is not looking at this tab. */
function systemAlert(title: string, body: string) {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
      new Notification(title, { body });
    }
  } catch {
    /* a browser that refuses is not an error */
  }
}

/**
 * Reminders and calendar news, shown as small pop-ups on any screen.
 *
 * Two sources, shown once between them:
 *  - this component works out reminders from the events the person can see (their own and the
 *    calendars shared with them), so shared calendars remind too;
 *  - the backend's own "EventReminder" and "CalendarShared" notices, which arrive live.
 */
export default function ReminderToasts({ token }: { token: string }) {
  const [items, setItems] = useState<Announcement[]>([]);
  const live = useChatLive();
  const agenda = useRef<GqlCalendarEvent[]>([]);

  const subscribe = live?.subscribe;
  useEffect(() => {
    return onAnnouncement((a) => {
      setItems((cur) => [...cur.slice(-3), a]);
      systemAlert(a.title, a.body);
      setTimeout(() => setItems((cur) => cur.filter((x) => x.id !== a.id)), SHOWN_FOR_MS);
    });
  }, []);

  // The backend's own notices.
  useEffect(
    () =>
      subscribe?.((event) => {
        if (event.type !== 'message') return;
        const m = event.message as typeof event.message & { calendarId?: string; eventId?: string; occurrenceStart?: string };
        if (m.category !== 'calendar' || m.direction === 'out' || m.silent) return;
        if (m.activityType === 'EventReminder' && m.calendarId && m.eventId && m.occurrenceStart) {
          const key = occurrenceKey(m.calendarId, m.eventId, m.occurrenceStart);
          const already = shownRecently(key);
          markShown(key);
          if (already) return; // this app told them a moment ago
        }
        announce({
          title: m.activityType === 'EventReminder' ? 'Reminder' : 'Calendar',
          body: m.text ?? m.content ?? '',
          href: '/calendar',
        });
      }),
    [subscribe]
  );

  // Reminders worked out here.
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const now = Date.now();
        const rows = await myAgenda(new Date(now - 60_000).toISOString(), new Date(now + LOOK_AHEAD_MS).toISOString(), token);
        if (!stopped) agenda.current = rows;
      } catch (err) {
        console.warn('reminders: events could not be read this time:', err); // tried again in a few minutes
      }
    };
    const check = () => {
      for (const due of dueReminders(agenda.current)) {
        announce({ title: due.title, body: due.body, href: '/calendar' });
      }
    };
    void load().then(check);
    const reload = setInterval(() => void load(), AGENDA_REFRESH_MS);
    const tick = setInterval(check, CHECK_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(reload);
      clearInterval(tick);
    };
  }, [token]);

  if (items.length === 0) return null;
  return (
    <div className="reminder-toasts" role="region" aria-label="Reminders" aria-live="polite" data-testid="reminder-toasts">
      {items.map((a) => (
        <div key={a.id} className="reminder-toast" data-testid="reminder-toast">
          <div className="reminder-toast-text">
            <strong>{a.title}</strong>
            <span>{a.body}</span>
            {a.href && (
              <Link href={a.href} onClick={() => setItems((cur) => cur.filter((x) => x.id !== a.id))}>
                Open calendar
              </Link>
            )}
          </div>
          <button type="button" className="reminder-toast-close" aria-label="Dismiss" onClick={() => setItems((cur) => cur.filter((x) => x.id !== a.id))}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
