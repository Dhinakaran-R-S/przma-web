'use client';

import { useState } from 'react';
import type { CalendarEventType, CreateEventInput } from '@/lib/calendar/calendar-client';
import { LEGACY_TYPES, scheduleChoices } from '@/lib/calendar/schedule-types';
import { startingCalendar } from '@/lib/calendar/default-calendar';
import type { CalendarInfo } from '@/lib/calendar/calendar-list';
import type { MergedCalendarEvent } from '@/lib/calendar/merged-event';
import { calendarLabel } from '@/lib/calendar/calendar-list';
import { DEFAULT_REMINDER, reminderChoices } from '@/lib/calendar/reminders';
import { joinVideo, splitVideo } from '@/lib/calendar/extras';
import { overlapping } from '@/lib/calendar/conflicts';
import type { QuickAdd } from '@/lib/calendar/quick-add';
import Choices from '@/components/app-shell/Choices';
import { slotMain } from '@/lib/calendar/calendar-palette';
import Modal from './Modal';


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
  draft,
  busyEvents = [],
  onScheduleWith,
}: {
  /** Filled in by "add by typing" or "find a time". */
  draft?: QuickAdd;
  /** My schedules, to warn about overlaps. */
  busyEvents?: MergedCalendarEvent[];
  /** Makes the schedule and invites these usernames; without it there is no invite box. */
  onScheduleWith?: (input: CreateEventInput, calendarId: string, guests: string[]) => Promise<string>;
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
    calendars.find((c) => c.calendarId === defaultCalendarId)?.calendarId ??
      startingCalendar(calendars)?.calendarId ?? // the default chosen in Manage calendars
      ''
  );
  const [reminders, setReminders] = useState<number[]>(editing ? (editing.reminders ?? []) : [DEFAULT_REMINDER]);
  const [title, setTitle] = useState(editing?.title ?? draft?.title ?? '');
  const [eventType, setEventType] = useState<CalendarEventType>(editing?.event_type ?? 'standard');
  const [repeat, setRepeat] = useState<'' | 'daily' | 'weekly' | 'monthly' | 'yearly'>(draft?.repeat ?? '');
  const [until, setUntil] = useState('');
  /** A repeating event's dates cannot be changed here: the backend would move the whole series to this one date. */
  const fixedDates = !!editing?.is_recurring;
  const [allDay, setAllDay] = useState(initialAllDay);
  const [start, setStart] = useState(toLocalInputValue(initialDate));
  const [end, setEnd] = useState(toLocalInputValue(editing?.end_at ? new Date(editing.end_at) : (draft?.end ?? new Date(initialDate.getTime() + 60 * 60 * 1000))));
  const [location, setLocation] = useState(editing?.location ?? draft?.location ?? '');
  const [details, setDetails] = useState(splitVideo(editing?.description ?? '').details);
  const [video, setVideo] = useState(splitVideo(editing?.description ?? '').video);
  const [invitees, setInvitees] = useState(draft?.guests.join(', ') ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const times = () => ({
    from: new Date(allDay ? `${start.slice(0, 10)}T00:00` : start),
    to: new Date(allDay ? `${end.slice(0, 10)}T23:59` : end),
  });
  const clashes = allDay ? [] : overlapping(busyEvents, times().from, times().to, editing?.id);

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
    if (submitting) return;
    if (!title.trim()) return;
    if (!calendarId) {
      setError('There is no calendar you can add schedules to.');
      return;
    }

    // An all-day event runs from the first day's midnight to the end of the last day.
    const { from, to } = times();
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      setError('Choose when the schedule starts and ends.');
      return;
    }
    if (to < from) {
      setError('The schedule ends before it starts.');
      return;
    }

    const input: CreateEventInput = {
      title: title.trim(),
      start_at: from.toISOString(),
      end_at: to.toISOString(),
      all_day: allDay,
      event_type: eventType,
      reminders: [...reminders].sort((a, b) => a - b),
      // When editing, an emptied box clears the value.
      ...(editing || location.trim() ? { location: location.trim() } : {}),
      ...(editing || details.trim() || video.trim() ? { description: joinVideo(details, video) } : {}),
      ...(!editing && repeat ? { recurrence: { freq: repeat, interval: 1, ...(until ? { until: new Date(`${until}T23:59`).toISOString() } : {}) } } : {}),
    };

    // The window closes and the event is on the grid at once; the backend confirms in the background, and if it
    // refuses, the event is taken off again and the reason is shown at the top of the calendar.
    setSubmitting(true);
    setError(null);
    const guests = [...new Set(invitees.split(/[,\s]+/).map((n) => n.replace(/^@/, '').trim()).filter(Boolean))];
    if (!editing && guests.length > 0 && onScheduleWith) {
      // Stays open until the invitations are sent, so a problem with them is seen here.
      try {
        await onScheduleWith(input, calendarId, guests);
        onClose();
      } catch (err) {
        if (err instanceof Error && err.name === 'AddedNotInvited') return onClose(); // the calendar shows why
        setError(err instanceof Error ? err.message : String(err));
        setSubmitting(false);
      }
      return;
    }
    void onSubmit(input, calendarId).catch(() => undefined);
    onClose();
  };

  return (
    <Modal title={editing ? (editing.is_recurring ? 'Edit repeating schedule' : 'Edit schedule') : 'New schedule'} onClose={onClose}>
      <form className="cal-form" onSubmit={handleSubmit}>
        <label className="cal-field">
          <span>Title</span>
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is happening?" data-testid="event-title" />
        </label>

        <Choices
          label="Calendar"
          testId="event-calendar"
          options={calendars.map((c) => ({ value: c.calendarId, label: calendarLabel(c), dot: slotMain(c.slot) }))}
          value={calendarId}
          onChange={setCalendarId}
        />

        <Choices
          label="Kind of schedule"
          testId="event-type"
          options={[...scheduleChoices(), ...LEGACY_TYPES.filter((t) => t.value === eventType)].map(({ value, label }) => ({ value, label }))}
          value={eventType}
          onChange={(v) => setEventType(v as CalendarEventType)}
        />

        {fixedDates && <p className="oli-hint">Changes apply to every date of this repeating schedule. To drop one date, use “Skip this occurrence”.</p>}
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

        {clashes.length > 0 && (
          <p className="cal-notice cal-notice-error" role="alert" data-testid="overlap-warning">
            You already have {clashes.slice(0, 3).map((c) => `“${c.title}”`).join(', ')} at this time. Change the time, or keep both.
          </p>
        )}

        {!editing && (
          <>
            <Choices
              label="Repeats"
              testId="event-repeat"
              options={[
                { value: '', label: 'Does not repeat' },
                { value: 'daily', label: 'Every day' },
                { value: 'weekly', label: 'Every week' },
                { value: 'monthly', label: 'Every month' },
                { value: 'yearly', label: 'Every year' },
              ]}
              value={repeat}
              onChange={(v) => setRepeat(v as typeof repeat)}
            />
            {repeat && (
              <label className="cal-field">
                <span>Until (optional)</span>
                <input type="date" value={until} min={start.slice(0, 10)} onChange={(e) => setUntil(e.target.value)} data-testid="event-until" />
              </label>
            )}
          </>
        )}

        <Choices
          label="Remind me (tick one or more, or none)"
          testId="event-reminder"
          multiple
          options={reminderChoices(reminders)}
          value={reminders.map(String)}
          onChange={(v) => setReminders(v.map(Number))}
        />

        {!editing && onScheduleWith && (
          <label className="cal-field">
            <span>Invite (usernames, optional)</span>
            <input value={invitees} onChange={(e) => setInvitees(e.target.value)} placeholder="raj, priya" data-testid="event-invitees" />
          </label>
        )}

        <label className="cal-field">
          <span>Video call link (optional)</span>
          <input value={video} onChange={(e) => setVideo(e.target.value)} placeholder="meet.jit.si/our-room" data-testid="event-video" />
        </label>

        <label className="cal-field">
          <span>Location (optional)</span>
          <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Where, or a link" data-testid="event-location" />
        </label>

        <label className="cal-field">
          <span>Details (optional)</span>
          <input value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Anything others should know" data-testid="event-details" />
        </label>

        {error && <p className="cal-error" role="alert">{error}</p>}

        <div className="cal-form-actions">
          <button type="button" className="cal-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cal-btn-primary" disabled={submitting || !title.trim()} data-testid="event-create">
            {editing ? 'Save changes' : submitting ? 'Adding…' : clashes.length > 0 ? 'Add anyway' : 'Add to calendar'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
