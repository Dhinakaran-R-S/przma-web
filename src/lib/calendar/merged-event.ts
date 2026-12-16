// Shared display shape for the unified calendar grid — the family
// calendar (Postgres, shared, multi-user) and the individual calendar
// (ADBC/SQLite, single-user) have genuinely different backends and
// schemas (see CalendarEvent's and IndividualCalendarController's
// moduledocs for why that split is real, not accidental), but there's
// no reason the UI itself needs two different looks. Both get mapped
// into this one shape so CalendarScreen can render them on the same
// FullCalendar grid, color-coded by `source`.
import type { CalendarEvent, CalendarEventType } from './calendar-client';
import type { IndividualCalendarEvent } from './individual-calendar-client';
import type { GqlCalendarEvent } from './graphql-calendar-client';
import { TASK_DONE } from './extras';

export type CalendarSource = 'family' | 'individual';

export interface MergedCalendarEvent {
  id: string;
  location?: string;
  description?: string;
  source: CalendarSource;
  title: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  event_type: CalendarEventType;
  created_by: string;
  resource_id?: string | null;
  zodiac_sign?: string | null;
  julian_day_number?: number;
  age?: number;
  occurrence_date?: string;
  /** GraphQL calendars only: which calendar the event is on, and my role there. */
  calendar_id?: string;
  my_role?: string;
  /** GraphQL calendars only: part of a repeating series, and this occurrence's own start. */
  is_recurring?: boolean;
  occurrence_start?: string;
  /** GraphQL calendars only: a note on this event that only I can see. */
  my_note?: string;
  /** GraphQL calendars only: minutes before the start at which people are reminded. */
  reminders?: number[];
  /** GraphQL calendars only: notes everyone on the schedule can read. */
  notes?: string;
  /** GraphQL calendars only: the repeat rule and the series' own first start and end. */
  recurrence?: GqlCalendarEvent['recurrence'];
  series_start?: string;
  series_end?: string;
  /** Who last changed it. */
  edited_by?: string;
  /** A task that has been ticked off. */
  done?: boolean;
}

export function fromFamilyEvent(e: CalendarEvent): MergedCalendarEvent {
  return {
    id: e.id,
    source: 'family',
    title: e.title,
    start_at: e.start_at,
    end_at: e.end_at,
    all_day: e.all_day,
    event_type: e.event_type,
    created_by: e.created_by,
    resource_id: e.resource_id,
    zodiac_sign: e.zodiac_sign,
    julian_day_number: e.julian_day_number,
    age: e.age,
    occurrence_date: e.occurrence_date,
  };
}

const KNOWN_EVENT_TYPES: CalendarEventType[] = ['meeting', 'appointment', 'birthday', 'anniversary', 'travel', 'task', 'personal', 'class', 'exam', 'reminder', 'holiday', 'scientific', 'astrological'];

// Maps the pulled GraphQL/LanceDB backend's event shape into the same
// MergedCalendarEvent the UI already renders. That backend has no
// event_type FIELD of its own — but GraphQLCalendarContainer.onCreate
// now writes our type selection into its free-text `category` field,
// so round-tripping it back out here (instead of hardcoding
// "standard") is what makes the type badges (🎂🏥🔬✨) show up again
// for events created through this backend. The type-specific detail
// fields (zodiac_sign, julian_day_number, age) are still genuinely
// absent — this schema never computed those, so there's nothing to
// read back for them.
export function fromGqlEvent(e: GqlCalendarEvent, source: CalendarSource): MergedCalendarEvent {
  const done = e.category === TASK_DONE;
  // `scheduleType` is the kind; schedules made before it existed (and the old science kinds) only have the category.
  const kind = (e.scheduleType && e.scheduleType !== 'other' ? e.scheduleType : e.category) as CalendarEventType;
  const eventType: CalendarEventType = done ? 'task' : KNOWN_EVENT_TYPES.includes(kind) ? kind : 'standard';

  return {
    id: e.eventId,
    source,
    title: e.title,
    start_at: e.occurrenceStart ?? e.startsAt,
    end_at: e.occurrenceEnd ?? e.endsAt ?? e.occurrenceStart ?? e.startsAt,
    all_day: e.allDay,
    event_type: eventType,
    created_by: e.createdBy,
    calendar_id: e.calendarId,
    my_role: e.myRole,
    is_recurring: e.isRecurring,
    occurrence_start: e.occurrenceStart,
    my_note: e.myNote ?? '',
    location: e.location ?? '',
    description: e.description ?? '',
    reminders: e.reminders ?? [],
    notes: e.notes ?? '',
    recurrence: e.recurrence,
    series_start: e.startsAt,
    series_end: e.endsAt ?? e.startsAt,
    edited_by: e.editedBy ?? '',
    done,
  };
}

// Holidays from the pulled backend's `holidays` query — a real
// feature this backend has that ours never did. Rendered on the same
// grid as regular events, but genuinely read-only (no owner, nothing
// to edit/cancel), marked by the "holiday:" id prefix rather than
// adding a whole new MergedCalendarEvent variant for one field.
export function isHolidayEventId(id: string): boolean {
  return id.startsWith('holiday:');
}

export function fromGqlHoliday(e: GqlCalendarEvent): MergedCalendarEvent {
  return {
    id: `holiday:${e.eventId}`,
    source: 'family',
    title: `🎉 ${e.title}`,
    start_at: e.occurrenceStart ?? e.startsAt,
    end_at: e.occurrenceEnd ?? e.endsAt ?? e.occurrenceStart ?? e.startsAt,
    all_day: true,
    event_type: 'standard',
    created_by: 'holiday',
  };
}

export function fromIndividualEvent(e: IndividualCalendarEvent, did: string): MergedCalendarEvent {
  return {
    id: e.id,
    source: 'individual',
    title: e.title,
    start_at: e.start_at,
    end_at: e.end_at,
    all_day: e.all_day === 1,
    event_type: (e.event_type as CalendarEventType) ?? 'standard',
    created_by: did,
  };
}

/**
 * The id an occurrence has on the grid. Every date of a repeating event shares the event's id, so the grid needs one per date,
 * or tapping one date opens another. Calls to the backend still use `id`.
 */
export function gridIdOf(ev: { id: string; is_recurring?: boolean; occurrence_start?: string }): string {
  return ev.is_recurring && ev.occurrence_start ? `${ev.id}_o${Date.parse(ev.occurrence_start)}` : ev.id;
}
