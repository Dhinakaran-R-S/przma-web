'use client';

import { useState } from 'react';
import type { CalendarEventType, CreateEventInput } from '@/lib/calendar/calendar-client';
import type { CalendarInfo } from '@/lib/calendar/calendar-list';
import type { MergedCalendarEvent } from '@/lib/calendar/merged-event';
import { calendarLabel } from '@/lib/calendar/calendar-list';
import { DEFAULT_REMINDER, REMINDER_CHOICES } from '@/lib/calendar/reminders';
import Modal from './Modal';

const EVENT_TYPES: { value: CalendarEventType; label: string; icon: string }[] = [
  { value: 'standard', label: 'Standard', icon: '' },
  { value: 'birthday', label: 'Birthday', icon: '🎂' },
  { value: 'appointment', label: 'Appointment', icon: '🏥' },
  { value: 'scientific', label: 'Scientific', icon: '🔬' },
  { value: 'astrological', label: 'Astrological', icon: '✨' },
];

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** "YYYY-MM-DDTHH:MM" in the viewer's own time, as the date-time inputs use it. */
const toLocalInputValue = (d: Date) => `${dayOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/**
 * The new-event form. Only fields the backend stores are offered: a title, a
 * type (kept as the event's category), when, where and details.
 */
export default function AddEventModal({
  initialDate,
  initialAllDay,
  calendars,
  defaultCalendarId,
  onSubmit,
  onClose,
  editing,
}: {
  /** Set to change an existing event instead of making a new one. */
  editing?: MergedCalendarEvent;
  initialDate: Date;
  initialAllDay: boolean;
  /** The calendars I may add events to. */
  calendars: CalendarInfo[];
  defaultCalendarId?: string;
  onSubmit: (input: CreateEventInput, calendarId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [calendarId, setCalendarId] = useState(
    calendars.find((c) => c.calendarId === defaultCalendarId)?.calendarId ?? calendars.find((c) => c.isDefault)?.calendarId ?? calendars[0]?.calendarId ?? ''
  );
  const [reminder, setReminder] = useState<number | null>(editing ? (editing.reminders?.[0] ?? null) : DEFAULT_REMINDER);
  const [title, setTitle] = useState(editing?.title ?? '');
  const [eventType, setEventType] = useState<CalendarEventType>(editing?.event_type ?? 'standard');
  const [repeat, setRepeat] = useState<'' | 'daily' | 'weekly' | 'monthly' | 'yearly'>('');
  const [until, setUntil] = useState('');
  /** A repeating event's dates cannot be changed here: the backend would move the whole series to this one date. */
  const fixedDates = !!editing?.is_recurring;
  const [allDay, setAllDay] = useState(initialAllDay);
  const [start, setStart] = useState(toLocalInputValue(initialDate));
  const [end, setEnd] = useState(toLocalInputValue(editing?.end_at ? new Date(editing.end_at) : new Date(initialDate.getTime() + 60 * 60 * 1000)));
  const [location, setLocation] = useState(editing?.location ?? '');
  const [details, setDetails] = useState(editing?.description ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Moving the start keeps the event's length, as calendars usually do. */
  function changeStart(value: string) {
    const length = new Date(end).getTime() - new Date(start).getTime();
    setStart(value);
    const next = new Date(value).getTime();
    if (!Number.isNaN(next) && length >= 0) setEnd(toLocalInputValue(new Date(next + length)));
  }

  /** All-day inputs hold only a date; the time already chosen is kept underneath. */
  const withDay = (value: string, day: string) => `${day}T${value.slice(11)}`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (!calendarId) {
      setError('There is no calendar you can add events to.');
      return;
    }

    // An all-day event runs from the first day's midnight to the end of the last day.
    const from = new Date(allDay ? `${start.slice(0, 10)}T00:00` : start);
    const to = new Date(allDay ? `${end.slice(0, 10)}T23:59` : end);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      setError('Choose when the event starts and ends.');
      return;
    }
    if (to < from) {
      setError('The event ends before it starts.');
      return;
    }

    const input: CreateEventInput = {
      title: title.trim(),
      start_at: from.toISOString(),
      end_at: to.toISOString(),
      all_day: allDay,
      event_type: eventType,
      reminders: reminder === null ? [] : [reminder],
      // When editing, an emptied box clears the value.
      ...(editing || location.trim() ? { location: location.trim() } : {}),
      ...(editing || details.trim() ? { description: details.trim() } : {}),
      ...(!editing && repeat ? { recurrence: { freq: repeat, interval: 1, ...(until ? { until: new Date(`${until}T23:59`).toISOString() } : {}) } } : {}),
    };

    // The window closes and the event is on the grid at once; the backend confirms in the background, and if it
    // refuses, the event is taken off again and the reason is shown at the top of the calendar.
    setSubmitting(true);
    setError(null);
    void onSubmit(input, calendarId).catch(() => undefined);
    onClose();
  };

  return (
    <Modal title={editing ? (editing.is_recurring ? 'Edit repeating event' : 'Edit event') : 'New event'} onClose={onClose}>
      <form className="cal-form" onSubmit={handleSubmit}>
        <label className="cal-field">
          <span>Calendar</span>
          <select value={calendarId} onChange={(e) => setCalendarId(e.target.value)} data-testid="event-calendar">
            {calendars.map((c) => (
              <option key={c.calendarId} value={c.calendarId}>
                {calendarLabel(c)}
              </option>
            ))}
          </select>
        </label>

        <label className="cal-field">
          <span>Title</span>
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is happening?" data-testid="event-title" />
        </label>

        <label className="cal-field">
          <span>Type</span>
          <select value={eventType} onChange={(e) => setEventType(e.target.value as CalendarEventType)}>
            {EVENT_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.icon ? `${t.icon} ` : ''}
                {t.label}
              </option>
            ))}
          </select>
        </label>

        {fixedDates && <p className="oli-hint">Changes apply to every date of this repeating event. To drop one date, use “Skip this occurrence”.</p>}
        <fieldset className="cal-form-dates" disabled={fixedDates}>
        <div className="cal-form-row">
          <label className="cal-field">
            <span>Starts</span>
            {allDay ? (
              <input type="date" value={start.slice(0, 10)} onChange={(e) => changeStart(withDay(start, e.target.value))} data-testid="event-start" />
            ) : (
              <input type="datetime-local" value={start} onChange={(e) => changeStart(e.target.value)} data-testid="event-start" />
            )}
          </label>
          <label className="cal-field">
            <span>Ends</span>
            {allDay ? (
              <input type="date" value={end.slice(0, 10)} onChange={(e) => setEnd(withDay(end, e.target.value))} data-testid="event-end" />
            ) : (
              <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} data-testid="event-end" />
            )}
          </label>
        </div>

        <label className="cal-checkbox">
          <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} data-testid="event-all-day" />
          <span>All day</span>
        </label>
        </fieldset>

        {!editing && (
          <div className="cal-form-row">
            <label className="cal-field">
              <span>Repeats</span>
              <select value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)} data-testid="event-repeat">
                <option value="">Does not repeat</option>
                <option value="daily">Every day</option>
                <option value="weekly">Every week</option>
                <option value="monthly">Every month</option>
                <option value="yearly">Every year</option>
              </select>
            </label>
            {repeat && (
              <label className="cal-field">
                <span>Until (optional)</span>
                <input type="date" value={until} min={start.slice(0, 10)} onChange={(e) => setUntil(e.target.value)} data-testid="event-until" />
              </label>
            )}
          </div>
        )}

        <label className="cal-field">
          <span>Remind me</span>
          <select
            value={reminder === null ? '' : String(reminder)}
            onChange={(e) => setReminder(e.target.value === '' ? null : Number(e.target.value))}
            data-testid="event-reminder"
          >
            {REMINDER_CHOICES.map((c) => (
              <option key={String(c.minutes)} value={c.minutes === null ? '' : String(c.minutes)}>
                {c.label}
              </option>
            ))}
          </select>
        </label>

        <label className="cal-field">
          <span>Location (optional)</span>
          <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Where, or a link" data-testid="event-location" />
        </label>

        <label className="cal-field">
          <span>Details (optional)</span>
          <input value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Anything others should know" data-testid="event-details" />
        </label>

        {error && <p className="cal-error" role="alert">⚠ {error}</p>}

        <div className="cal-form-actions">
          <button type="button" className="cal-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cal-btn-primary" disabled={submitting || !title.trim()} data-testid="event-create">
            {editing ? 'Save changes' : submitting ? 'Adding…' : 'Add to calendar'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
