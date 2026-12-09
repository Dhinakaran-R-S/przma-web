'use client';

import { useState } from 'react';
import { isHolidayEventId, type MergedCalendarEvent } from '@/lib/calendar/merged-event';
import { allDayDate } from '@/lib/calendar/schedule-x-dates';
import Modal from './Modal';
import EventInvitesPanel from './EventInvitesPanel';
import { savePrivateNote, skipOccurrence } from '@/lib/backend/calendar-manage';
import { updateEvent } from '@/lib/calendar/graphql-calendar-client';
import { calendarLabel, type CalendarInfo } from '@/lib/calendar/calendar-list';
import { REMINDER_CHOICES, reminderLabel } from '@/lib/calendar/reminders';

const TYPE_ICON: Record<string, string> = {
  standard: '📅',
  birthday: '🎂',
  appointment: '🏥',
  scientific: '🔬',
  astrological: '✨',
};

/** All-day events show the date only; others the date and time, without seconds. */
function when(iso: string, allDay: boolean | undefined): string {
  if (allDay) return allDayDate(iso).toLocaleString(undefined, { dateStyle: 'medium' });
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export default function EventDetailModal({
  event,
  onDelete,
  onEdit,
  onClose,
  invites,
  calendar,
}: {
  /** The calendar this event is on (name, owner, my role). */
  calendar?: CalendarInfo;
  event: MergedCalendarEvent;
  onDelete: (id: string) => Promise<void>;
  onEdit?: (event: MergedCalendarEvent) => void;
  onClose: () => void;
  /** Set by the GraphQL calendar: turns on guests, RSVP and skipping an occurrence. */
  invites?: { token: string; did: string; onChanged?: () => void };
}) {
  const [deleting, setDeleting] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [skipError, setSkipError] = useState<string | null>(null);
  const isHoliday = isHolidayEventId(event.id);
  const [reminderError, setReminderError] = useState<string | null>(null);
  const [reminders, setReminders] = useState<number[]>(event.reminders ?? []);
  const [note, setNote] = useState(event.my_note ?? '');
  const [savedNote, setSavedNote] = useState(event.my_note ?? '');
  const [noteState, setNoteState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  const saveNote = async () => {
    if (!invites || !event.calendar_id) return;
    setNoteState({ busy: true, error: null });
    try {
      await savePrivateNote(event.calendar_id, event.id, note, invites.token);
      setSavedNote(note);
      setNoteState({ busy: false, error: null });
      invites.onChanged?.();
    } catch (err) {
      setNoteState({ busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    await onDelete(event.id);
    onClose();
  };

  const canEdit = event.my_role === 'owner' || event.my_role === 'editor';

  /** One reminder per event from this form; the change applies to everyone the event reminds. */
  const changeReminder = async (value: string) => {
    if (!invites || !event.calendar_id) return;
    const next = value === '' ? [] : [Number(value)];
    const before = reminders;
    setReminders(next);
    setReminderError(null);
    try {
      await updateEvent(event.calendar_id, event.id, { reminders: next }, invites.token);
      invites.onChanged?.();
    } catch (err) {
      setReminders(before);
      setReminderError(err instanceof Error ? err.message : String(err));
    }
  };
  const canSkip = !!invites && !isHoliday && !!event.calendar_id && !!event.is_recurring && !!event.occurrence_start && canEdit;

  const handleSkip = async () => {
    if (!invites || !event.calendar_id || !event.occurrence_start) return;
    setSkipping(true);
    setSkipError(null);
    try {
      await skipOccurrence(event.calendar_id, event.id, event.occurrence_start, invites.token);
      invites.onChanged?.();
      onClose();
    } catch (err) {
      setSkipError(err instanceof Error ? err.message : String(err));
      setSkipping(false);
    }
  };

  const detailLines: string[] = [];
  if (event.event_type === 'birthday' && event.age != null) detailLines.push(`Turns ${event.age}`);
  if (event.event_type === 'astrological' && event.zodiac_sign) detailLines.push(`Sign: ${event.zodiac_sign}`);
  if (event.event_type === 'scientific' && event.julian_day_number) detailLines.push(`Julian Day Number: ${event.julian_day_number}`);
  if (event.event_type === 'appointment' && event.resource_id) detailLines.push(`Resource: ${event.resource_id}`);

  return (
    <Modal title={`${TYPE_ICON[event.event_type] ?? ''} ${event.title}`} onClose={onClose}>
      <div className="cal-detail">
        <span className={`cal-source-badge cal-source-badge-${event.source}`} data-testid="event-calendar-name">
          {calendar ? calendarLabel(calendar) : event.source === 'family' ? 'Family calendar' : 'My calendar'}
        </span>
        {calendar && !calendar.canAdd && !isHoliday && <p className="oli-hint">You can view this calendar but not change it.</p>}

        <dl className="cal-detail-grid">
          <dt>Starts</dt>
          <dd>{when(event.start_at, event.all_day)}</dd>
          <dt>Ends</dt>
          <dd>{when(event.end_at, event.all_day)}</dd>
          {event.location && (
            <>
              <dt>Where</dt>
              <dd>{event.location}</dd>
            </>
          )}
          {event.description && (
            <>
              <dt>Details</dt>
              <dd>{event.description}</dd>
            </>
          )}
          {!isHoliday && invites && event.created_by !== invites.did && (
            <>
              <dt>Created by</dt>
              <dd>{(event.created_by ?? '').replace(/^did:przma:/, '')}</dd>
            </>
          )}
          {!isHoliday && invites && event.calendar_id && (
            <>
              <dt>Reminder</dt>
              <dd>
                {canEdit && reminders.length <= 1 ? (
                  <select value={reminders.length === 0 ? '' : String(reminders[0])} onChange={(e) => void changeReminder(e.target.value)} aria-label="Reminder" data-testid="detail-reminder">
                    {REMINDER_CHOICES.map((c) => (
                      <option key={String(c.minutes)} value={c.minutes === null ? '' : String(c.minutes)}>
                        {c.label}
                      </option>
                    ))}
                    {reminders.length === 1 && !REMINDER_CHOICES.some((c) => c.minutes === reminders[0]) && (
                      <option value={String(reminders[0])}>{reminderLabel(reminders[0])}</option>
                    )}
                  </select>
                ) : reminders.length === 0 ? (
                  'None'
                ) : (
                  reminders.map(reminderLabel).join(', ')
                )}
              </dd>
            </>
          )}
        </dl>

        {detailLines.length > 0 && (
          <ul className="cal-detail-extra">
            {detailLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}

        {isHoliday && (
          <p style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
            Holiday — read-only, nothing to edit or delete.
          </p>
        )}

        {invites && !isHoliday && event.calendar_id && (
          <EventInvitesPanel
            calendarId={event.calendar_id}
            eventId={event.id}
            myDid={invites.did}
            token={invites.token}
            canInvite={canEdit}
          />
        )}

        {invites && !isHoliday && event.calendar_id && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: '10px 0' }}>
            <label htmlFor="private-note">My private note (only you see it)</label>
            <textarea id="private-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} data-testid="private-note" />
            <button type="button" className="cal-btn-secondary" onClick={() => void saveNote()} disabled={noteState.busy || note === savedNote} data-testid="private-note-save">
              {noteState.busy ? 'Saving…' : 'Save note'}
            </button>
            {noteState.error && <p className="cal-notice cal-notice-error" role="alert">⚠ {noteState.error}</p>}
          </div>
        )}

        {skipError && <p className="cal-notice cal-notice-error" role="alert">⚠ {skipError}</p>}
        {reminderError && <p className="cal-notice cal-notice-error" role="alert">⚠ {reminderError}</p>}

        <div className="cal-form-actions">
          <button type="button" className="cal-btn-secondary" onClick={onClose}>
            Close
          </button>
          {canSkip && (
            <button type="button" className="cal-btn-secondary" onClick={handleSkip} disabled={skipping} data-testid="skip-occurrence">
              {skipping ? 'Skipping…' : 'Skip this occurrence'}
            </button>
          )}
          {onEdit && canEdit && !isHoliday && (
            <button type="button" className="cal-btn-primary" onClick={() => onEdit(event)} data-testid="event-edit">
              Edit
            </button>
          )}
          {!isHoliday && (canEdit || !invites) && (
            <button type="button" className="cal-btn-danger" onClick={handleDelete} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete event'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
