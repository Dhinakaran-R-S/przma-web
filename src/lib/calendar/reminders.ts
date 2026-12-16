/**
 * reminders.ts
 * ────────────
 * "Remind me before an event."
 *
 * The backend keeps a list of minutes on each event (e.g. [10]) and, a minute-by-minute
 * job later, sends a notification to the event's creator and to everyone who accepted an
 * invitation. People who only have the calendar shared with them get nothing from it.
 *
 * So the app also works out the reminders itself, from the events it can see (the
 * backend's `myAgenda`, which includes shared calendars), and shows them while it is
 * open. A reminder is shown once: this file remembers what was shown, and a backend
 * notification for the same occurrence right after a local one is not shown again.
 */
import type { GqlCalendarEvent } from './graphql-calendar-client';

/** Ten minutes before, unless the person chooses otherwise. */
export const DEFAULT_REMINDER = 10;

export const REMINDER_CHOICES: { minutes: number | null; label: string }[] = [
  { minutes: null, label: 'No reminder' },
  { minutes: 0, label: 'When it starts' },
  { minutes: 5, label: '5 minutes before' },
  { minutes: 10, label: '10 minutes before' },
  { minutes: 15, label: '15 minutes before' },
  { minutes: 30, label: '30 minutes before' },
  { minutes: 60, label: '1 hour before' },
  { minutes: 1440, label: '1 day before' },
];

export function reminderLabel(minutes: number): string {
  return REMINDER_CHOICES.find((c) => c.minutes === minutes)?.label ?? `${minutes} minutes before`;
}

/** The reminders to tick, plus any other time the schedule already has. None ticked means no reminder. */
export function reminderChoices(current: number[] = []): { value: string; label: string }[] {
  const listed = REMINDER_CHOICES.flatMap((c) => (c.minutes === null ? [] : [c.minutes]));
  return [...listed, ...current.filter((m) => !listed.includes(m))].map((m) => ({ value: String(m), label: reminderLabel(m) }));
}

export interface DueReminder {
  /** Same for every minutes-value of one occurrence: what a backend notification can be matched on. */
  occurrence: string;
  title: string;
  body: string;
  calendarId: string;
}

export const occurrenceKey = (calendarId: string, eventId: string, start: string | number): string =>
  `${calendarId}:${eventId}:${typeof start === 'number' ? start : Date.parse(start)}`;

/** The backend's reminder job runs every minute, so its notice can trail ours by about that much. */
const WINDOW_MS = 150_000;
const shown = new Map<string, number>(); // occurrence key → when a reminder for it was last shown
const fired = new Set<string>(); // occurrence key + minutes

/** Remembers that a reminder for this occurrence was shown (by the backend or by us). */
export function markShown(occurrence: string, now = Date.now()): void {
  shown.set(occurrence, now);
}

/** True if a reminder for this occurrence was shown in the last few minutes. */
export function shownRecently(occurrence: string, now = Date.now()): boolean {
  const at = shown.get(occurrence);
  return at !== undefined && now - at < WINDOW_MS;
}

export function resetReminders(): void {
  shown.clear();
  fired.clear();
}

const timeText = (iso: string, allDay: boolean) =>
  new Date(iso).toLocaleString([], allDay ? { dateStyle: 'medium' } : { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Reminders that have just come due, and have not been shown yet. A reminder counts as due
 * from its time until `graceMs` later: after that it is stale and is dropped, so opening
 * the app hours later does not replay old ones.
 */
export function dueReminders(events: GqlCalendarEvent[], now = Date.now(), graceMs = 2 * 60_000): DueReminder[] {
  const out: DueReminder[] = [];
  for (const e of events) {
    if (e.status && e.status !== 'active') continue;
    const start = e.occurrenceStart ?? e.startsAt;
    const startMs = Date.parse(start);
    if (Number.isNaN(startMs)) continue;
    const occurrence = occurrenceKey(e.calendarId, e.eventId, startMs);
    for (const minutes of e.reminders ?? []) {
      const at = startMs - minutes * 60_000;
      const key = `${occurrence}:${minutes}`;
      if (now < at || now >= at + graceMs || fired.has(key)) continue;
      fired.add(key);
      if (shownRecently(occurrence, now)) continue; // the backend already told them
      markShown(occurrence, now);
      out.push({
        occurrence,
        calendarId: e.calendarId,
        title: e.title,
        body: `${minutes === 0 ? 'Starting now' : `In ${minutes < 60 ? `${minutes} min` : minutes % 1440 === 0 ? `${minutes / 1440} day(s)` : minutes % 60 === 0 ? `${minutes / 60} hour(s)` : `${minutes} min`}`} · ${timeText(start, e.allDay)}`,
      });
    }
  }
  return out;
}

// ── a tiny bus between the watcher and the toasts ────────────────────────

export interface Announcement {
  id: string;
  title: string;
  body: string;
  href?: string;
}

const listeners = new Set<(a: Announcement) => void>();
export const onAnnouncement = (fn: (a: Announcement) => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const announce = (a: Omit<Announcement, 'id'>): void => {
  const full = { ...a, id: `${Date.now()}-${Math.random().toString(36).slice(2)}` };
  listeners.forEach((fn) => fn(full));
};
