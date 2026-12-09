'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ScheduleXCalendar, useCalendarApp } from '@schedule-x/react';
import { createViewDay, createViewList, createViewMonthAgenda, createViewMonthGrid, createViewWeek } from '@schedule-x/calendar';
import { createDragAndDropPlugin } from '@schedule-x/drag-and-drop';
import { createResizePlugin } from '@schedule-x/resize';
import { createCurrentTimePlugin } from '@schedule-x/current-time';
import { createScrollControllerPlugin } from '@schedule-x/scroll-controller';
import { createTimezoneSelectPlugin, translations as timezoneSelectTranslations } from '@schedule-x/timezone-select';
import { useTheme } from '@/lib/app-shell/ThemeContext';
// Side-effect import, not a named import: @schedule-x/calendar's own
// bundled code references a bare GLOBAL `Temporal` identifier (no
// import at all in its source — confirmed by reading the actual
// dist/core.js), not the module's named export. Importing the named
// `{ Temporal }` export instead creates a SECOND, separate class
// (confirmed directly: triggered "selectedDate must be a temporal
// plain date" because `instanceof Temporal.PlainDate` failed across
// the two different instances). This patches globalThis.Temporal once,
// so both this file's `Temporal.*` calls below and the library's
// internal instanceof checks resolve to the identical classes.
import 'temporal-polyfill/global';
import '@schedule-x/theme-default/dist/index.css';
// The timezone plugin ships its own stylesheet; without it the dropdown's
// arrow icon renders at its natural (huge) size and pushes the whole grid
// off-screen.
import '@schedule-x/timezone-select/index.css';

import type { CreateEventInput } from '@/lib/calendar/calendar-client';
import { gridIdOf, isHolidayEventId, type MergedCalendarEvent } from '@/lib/calendar/merged-event';
import { calendarLabel, type CalendarInfo } from '@/lib/calendar/calendar-list';
import { slotColors, slotMain } from '@/lib/calendar/calendar-palette';
import { BROWSER_TIMEZONE, isoToZoned, allDayDate, temporalToIso, localeFirstDay, initialScrollTime } from '@/lib/calendar/schedule-x-dates';
import AddEventModal from './AddEventModal';
import EventDetailModal from './EventDetailModal';
import InviteMemberModal, { type ShareRole } from './InviteMemberModal';
import NewCalendarModal from './NewCalendarModal';
import ManageCalendarsModal from './ManageCalendarsModal';
import './calendar.css';

// Every calendar gets its own colour slot (calendar-palette.ts); holidays have theirs.
const CALENDARS = {
  ...slotColors(),
  holiday: {
    colorName: 'holiday',
    label: 'Holidays',
    readonly: true,
    lightColors: { main: '#c53030', container: '#fde1e1', onContainer: '#5c1111' },
    darkColors: { main: '#f4a3a3', container: '#5c2020', onContainer: '#fde1e1' },
  },
};

/** Calendars the person switched off, remembered in this browser only. */
const HIDDEN_KEY = 'przma.calendar.hidden';
function readHidden(): Set<string> {
  try {
    const list = JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? '[]');
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}
function saveHidden(hidden: Set<string>) {
  try {
    window.localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
  } catch {
    /* not remembered: the calendars simply all show again next time */
  }
}

/**
 * Schedule-X-based calendar screen. Shows every calendar the person can see on one
 * timeline (their own and the ones shared with them), each in its own colour, with a
 * switch to hide any of them. Events can be added to any calendar the person may write
 * to; calendars they own can be shared, as a whole, with other people.
 */
export default function ScheduleXCalendarScreen({
  did,
  events,
  onCreate,
  onUpdate,
  onDelete,
  onEdit,
  liveNote,
  conflictError,
  calendars,
  onShare,
  onNewCalendar,
  invites,
}: {
  did: string;
  events: MergedCalendarEvent[];
  /** Every calendar on the timeline. */
  calendars: CalendarInfo[];
  /** Shares a whole calendar with one person. */
  onShare: (calendarId: string, did: string, role: ShareRole) => Promise<void>;
  onNewCalendar: (name: string, color: string) => Promise<void>;
  onCreate: (input: CreateEventInput, calendarId: string) => Promise<void>;
  onUpdate: (eventId: string, input: { start_at: string; end_at: string }) => Promise<void>;
  onDelete: (eventId: string) => Promise<void>;
  /** Saves changes to an event's title, times and details; without it there is no Edit button. */
  onEdit?: (eventId: string, input: CreateEventInput) => Promise<void>;
  liveNote: string | null;
  conflictError?: string | null;
  /** GraphQL calendar only: enables guests, RSVP, skipping an occurrence and "Manage calendars". */
  invites?: { token: string; did: string; onChanged?: () => void };
}) {
  const [addModal, setAddModal] = useState<{ date: Date; allDay: boolean } | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const eventsRef = useRef<MergedCalendarEvent[]>([]);
  const [shareFor, setShareFor] = useState<CalendarInfo | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  // Read after mounting: the server render has no browser storage.
  useEffect(() => setHidden(readHidden()), []);
  const toggleCalendar = (id: string) =>
    setHidden((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      saveHidden(next);
      return next;
    });
  const slotOf = useMemo(() => new Map(calendars.map((c) => [c.calendarId, c.slot])), [calendars]);
  const writable = useMemo(() => calendars.filter((c) => c.canAdd), [calendars]);
  const { isDark } = useTheme();

  // navigator.language, not a hardcoded 'en-US' — Schedule-X uses this for
  // its own date/number formatting (Intl under the hood), so this alone is
  // real i18n for date display without needing per-language UI string
  // dictionaries. Read once: a live language switch mid-session isn't a
  // real scenario (the browser's own setting doesn't change without a
  // reload), and useCalendarApp's config is initial-state-only anyway —
  // see the events.set() comment below for why that matters here too.
  const locale = useMemo(() => (typeof navigator !== 'undefined' ? navigator.language : 'en-US'), []);

  const calendarApp = useCalendarApp(
    {
      // Opens on Day at every width (the phone app's layout); Week, Month,
      // Schedule and Month+agenda are one tap away in the View dropdown.
      views: [createViewDay(), createViewWeek(), createViewMonthGrid(), createViewList(), createViewMonthAgenda()],
      defaultView: 'day',
      selectedDate: Temporal.Now.plainDateISO(),
      events: [],
      locale,
      timezone: BROWSER_TIMEZONE,
      firstDayOfWeek: localeFirstDay(locale),
      isDark,
      calendars: CALENDARS,
      // Full 24h day with a tall, scrollable time grid; hours shown in the
      // viewer's own 12/24h convention rather than a hardcoded one.
      weekOptions: {
        gridHeight: 1600,
        nDays: 7,
        eventWidth: 95,
        eventOverlap: true,
        gridStep: 60,
        timeAxisFormatOptions: { hour: 'numeric', minute: '2-digit' },
      },
      monthGridOptions: { nEventsPerDay: 4 },
      // Only the timezone-select plugin's OWN UI strings (its dropdown
      // label etc.) — Schedule-X ships no bundled translations for the
      // rest of its UI, so full multi-language support beyond date
      // formatting would mean writing those dictionaries ourselves; not
      // done here since no specific language was requested.
      translations: timezoneSelectTranslations,
      callbacks: {
        onEventClick(event) {
          setSelectedEventId(String(event.id));
        },
        onClickDateTime(dateTime) {
          setAddModal({ date: new Date(dateTime.toInstant().epochMilliseconds), allDay: false });
        },
        onClickDate(date) {
          setAddModal({ date: new Date(date.toZonedDateTime(BROWSER_TIMEZONE).toInstant().epochMilliseconds), allDay: true });
        },
        onEventUpdate(event) {
          // The grid's id names one date; the backend is told the event's own id.
          const dragged = eventsRef.current.find((e) => gridIdOf(e) === String(event.id));
          onUpdate(dragged?.id ?? String(event.id), {
            start_at: temporalToIso(event.start as Temporal.ZonedDateTime | Temporal.PlainDate),
            end_at: temporalToIso(event.end as Temporal.ZonedDateTime | Temporal.PlainDate),
          }).catch((err) => console.warn('drag/resize update failed', err));
        },
      },
    },
    [
      createDragAndDropPlugin(),
      // 15-minute snapping when stretching an event's bottom edge.
      createResizePlugin(15),
      // The red "now" line across today's column / the whole week.
      createCurrentTimePlugin({ fullWeekWidth: true }),
      createScrollControllerPlugin({ initialScroll: initialScrollTime() }),
      createTimezoneSelectPlugin(),
    ]
  );

  // isDark in the config above only seeds the INITIAL theme (same
  // initial-state-only limitation useCalendarApp's config has everywhere
  // else in this file) — toggling the app's real dark-mode switch later
  // needs this imperative call to actually change Schedule-X's own theme.
  useEffect(() => {
    calendarApp?.setTheme(isDark ? 'dark' : 'light');
  }, [calendarApp, isDark]);

  // The calendar app's own event store is only seeded once at creation
  // (useCalendarApp's config is initial state, not reactive) — every
  // subsequent change to our real `events` prop (REST refresh, the
  // family calendar's WebSocket broadcast) has to be pushed in
  // imperatively via events.set, which is Schedule-X's own documented
  // way to update events after mount.
  useEffect(() => {
    if (!calendarApp) return;

    calendarApp.events.set(
      events
        .filter((ev) => isHolidayEventId(ev.id) || !ev.calendar_id || !hidden.has(ev.calendar_id))
        .map((ev) => {
        const isHoliday = isHolidayEventId(ev.id);
        const startIso = ev.occurrence_date ?? ev.start_at;
        let start: Temporal.ZonedDateTime | Temporal.PlainDate;
        let end: Temporal.ZonedDateTime | Temporal.PlainDate;
        if (ev.all_day) {
          const startDate = allDayDate(startIso);
          const endDate = allDayDate(ev.end_at);
          start = startDate;
          // Schedule-X rejects an end before the start; an all-day event
          // whose end is missing/earlier shows as a single day instead.
          end = Temporal.PlainDate.compare(endDate, startDate) < 0 ? startDate : endDate;
        } else {
          start = isoToZoned(startIso, BROWSER_TIMEZONE);
          end = isoToZoned(ev.end_at, BROWSER_TIMEZONE);
        }
        return {
          id: gridIdOf(ev),
          title: ev.title,
          start,
          end,
          calendarId: isHoliday ? 'holiday' : (slotOf.get(ev.calendar_id ?? '') ?? 'cal0'),
          description: ev.event_type !== 'standard' ? ev.event_type : undefined,
          _options: {
            // Holidays, and events on calendars I can only view, cannot be moved.
            disableDND: isHoliday || ev.my_role === 'viewer',
            disableResize: isHoliday || ev.my_role === 'viewer',
          },
        };
      })
    );
  }, [calendarApp, events, hidden, slotOf]);

  const selectedEvent = events.find((e) => gridIdOf(e) === selectedEventId) ?? null;
  const [editing, setEditing] = useState<MergedCalendarEvent | null>(null);
  eventsRef.current = events;

  return (
    <div className={`cal-page${isDark ? ' cal-dark' : ''}`}>
      <div className="cal-header">
        <h1>Calendar</h1>
        <p>Your time, and the calendars family and teams share with you. Tap any time to add an event.</p>
      </div>

      <div className="cal-toolbar">
        <div className="cal-calendars" data-testid="calendar-strip">
          {calendars.map((c) => {
            const off = hidden.has(c.calendarId);
            return (
              <span key={c.calendarId} className={`cal-chip cal-cal-chip${off ? ' is-off' : ''}`} data-testid="calendar-chip">
                <button
                  type="button"
                  className="cal-cal-toggle"
                  aria-pressed={!off}
                  title={off ? 'Show this calendar' : 'Hide this calendar'}
                  onClick={() => toggleCalendar(c.calendarId)}
                  data-testid="calendar-toggle"
                >
                  <span className="cal-legend-dot" style={{ background: off ? 'transparent' : slotMain(c.slot), border: `2px solid ${slotMain(c.slot)}` }} />
                  {calendarLabel(c)}
                </button>
                {c.owned && (
                  <button type="button" className="cal-cal-share" onClick={() => setShareFor(c)} data-testid="calendar-share">
                    Share
                  </button>
                )}
                {!c.owned && <span className="cal-cal-role">{c.role === 'editor' ? 'can edit' : 'view only'}</span>}
              </span>
            );
          })}
          <button className="cal-btn-secondary" onClick={() => setNewOpen(true)} data-testid="calendar-new">
            + New calendar
          </button>
        </div>

        {invites && (
          <button className="cal-btn-secondary" onClick={() => setManageOpen(true)} data-testid="manage-calendars">
            Manage calendars
          </button>
        )}

        <button className="cal-add-btn" onClick={() => setAddModal({ date: new Date(), allDay: false })} disabled={writable.length === 0}>
          + Add event
        </button>
      </div>

      {liveNote && <p className="cal-notice cal-notice-info">🔔 {liveNote}</p>}
      {conflictError && <p className="cal-notice cal-notice-error">⚠ {conflictError}</p>}

      <div className="cal-grid-wrap" style={{ height: 'clamp(480px, calc(100vh - 220px), 720px)' }}>
        <ScheduleXCalendar calendarApp={calendarApp} />
      </div>

      <button
        className="cal-fab"
        aria-label="Add event"
        onClick={() => setAddModal({ date: new Date(), allDay: false })}
        disabled={writable.length === 0}
      >
        +
      </button>

      {addModal && (
        <AddEventModal
          initialDate={addModal.date}
          initialAllDay={addModal.allDay}
          calendars={writable}
          onSubmit={onCreate}
          onClose={() => setAddModal(null)}
        />
      )}

      {editing && (
        <AddEventModal
          editing={editing}
          initialDate={new Date(editing.start_at)}
          initialAllDay={!!editing.all_day}
          calendars={calendars.filter((c) => c.calendarId === editing.calendar_id)}
          onSubmit={(input) => onEdit!(editing.id, input)}
          onClose={() => setEditing(null)}
        />
      )}

      {selectedEvent && (
        <EventDetailModal
          event={selectedEvent}
          calendar={calendars.find((c) => c.calendarId === selectedEvent.calendar_id)}
          onDelete={onDelete}
          onEdit={onEdit ? (ev) => { setSelectedEventId(null); setEditing(ev); } : undefined}
          onClose={() => setSelectedEventId(null)}
          invites={invites}
        />
      )}

      {shareFor && (
        <InviteMemberModal
          calendarName={shareFor.name}
          onInvite={(who, role) => onShare(shareFor.calendarId, who, role)}
          onClose={() => setShareFor(null)}
        />
      )}

      {newOpen && <NewCalendarModal onCreate={onNewCalendar} onClose={() => setNewOpen(false)} />}

      {manageOpen && invites && (
        <ManageCalendarsModal token={invites.token} onChanged={() => invites.onChanged?.()} onClose={() => setManageOpen(false)} />
      )}
    </div>
  );
}
