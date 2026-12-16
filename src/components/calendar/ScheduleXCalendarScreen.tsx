'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ScheduleXCalendar, useCalendarApp } from '@schedule-x/react';
import { createViewDay, createViewList, createViewMonthAgenda, createViewMonthGrid, createViewWeek } from '@schedule-x/calendar';
import { createDragAndDropPlugin } from '@schedule-x/drag-and-drop';
import { createResizePlugin } from '@schedule-x/resize';
import { createCurrentTimePlugin } from '@schedule-x/current-time';
import { createScrollControllerPlugin } from '@schedule-x/scroll-controller';
import { createCalendarControlsPlugin } from '@schedule-x/calendar-controls';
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
import PeopleScheduleModal from './PeopleScheduleModal';
import EventDetailModal from './EventDetailModal';
import InviteMemberModal, { type ShareRole } from './InviteMemberModal';
import NewCalendarModal from './NewCalendarModal';
import ManageCalendarsModal from './ManageCalendarsModal';
import CalendarTools, { QuickAddBox } from './CalendarTools';
import MiniMonth from './MiniMonth';
import Icon from '@/components/app-shell/Icon';
import type { QuickAdd } from '@/lib/calendar/quick-add';
import type { TrashEntry } from '@/lib/calendar/local-history';
import './calendar.css';

// Every calendar gets its own color slot (calendar-palette.ts); holidays have theirs.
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

/** The views, as buttons. The wide ones need more room than a phone has. */
const VIEWS = [
  { name: 'day', label: 'Day' },
  { name: 'week', label: 'Week', wide: true },
  { name: 'month-grid', label: 'Month', wide: true },
  { name: 'month-agenda', label: 'Agenda' },
  { name: 'list', label: 'List' },
];

/** The local day a schedule starts on. */
const isoDay = (e: MergedCalendarEvent) => {
  const iso = e.occurrence_date ?? e.start_at;
  if (e.all_day) return iso.slice(0, 10);
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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
 * timeline (their own and the ones shared with them), each in its own color, with a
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
  onScheduleWith,
  liveNote,
  conflictError,
  calendars,
  onShare,
  onNewCalendar,
  invites,
  tools,
  undo,
}: {
  /** GraphQL calendar only: tasks and restoring from the trash. */
  tools?: {
    onAddTask: (title: string, day: string, calendarId: string) => Promise<void>;
    onSetDone: (event: MergedCalendarEvent, done: boolean) => Promise<void>;
    onRestore: (entry: TrashEntry) => Promise<void>;
  };
  /** The last change, while it can still be undone. */
  undo?: { label: string; run: () => void } | null;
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
  /** Makes a schedule and invites people to it; without it there is no "Schedule with people" button. */
  onScheduleWith?: (input: CreateEventInput, calendarId: string, guests: string[]) => Promise<string>;
  liveNote: string | null;
  conflictError?: string | null;
  /** GraphQL calendar only: enables guests, RSVP, skipping an occurrence and "Manage calendars". */
  invites?: { token: string; did: string; onChanged?: () => void };
}) {
  const [addModal, setAddModal] = useState<{ date: Date; allDay: boolean; draft?: QuickAdd } | null>(null);
  /** A schedule opened from search that is not in the loaded range. */
  const [peek, setPeek] = useState<MergedCalendarEvent | null>(null);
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

  const [controls] = useState(() => createCalendarControlsPlugin());
  const [view, setView] = useState(() => (typeof window !== 'undefined' && window.innerWidth >= 900 ? 'week' : 'day'));

  /** The day the grid is on (yyyy-mm-dd), kept in step with the small month beside it. */
  const [shownDay, setShownDay] = useState(() => Temporal.Now.plainDateISO().toString());
  const busyDays = useMemo(() => new Set(events.filter((e) => !isHolidayEventId(e.id) && !hidden.has(e.calendar_id ?? '')).map((e) => isoDay(e))), [events, hidden]);

  const calendarApp = useCalendarApp(
    {
      // Opens on Day at every width (the phone app's layout); Week, Month,
      // Schedule and Month+agenda are one tap away in the View dropdown.
      views: [createViewDay(), createViewWeek(), createViewMonthGrid(), createViewList(), createViewMonthAgenda()],
      // A wide screen starts on the week, a phone on the day.
      defaultView: typeof window !== 'undefined' && window.innerWidth >= 900 ? 'week' : 'day',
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
        // The grid can change view by itself (a day tapped in Month, a narrow window): keep the buttons in step.
        onRangeUpdate() {
          const now = controls.getView?.();
          if (now) setView(now);
          const day = controls.getDate?.();
          if (day) setShownDay(String(day).slice(0, 10));
        },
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
      controls,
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
          title: ev.done ? `✓ ${ev.title}` : ev.title,
          start,
          end,
          calendarId: isHoliday ? 'holiday' : (slotOf.get(ev.calendar_id ?? '') ?? 'cal0'),
          description: ev.event_type !== 'standard' ? ev.event_type : undefined,
          _options: {
            // The list view prints times for every event, midnight included; the style sheet swaps them for "All day".
            additionalClasses: ev.all_day ? ['is-all-day'] : [],
            // Holidays, and events on calendars I can only view, cannot be moved.
            disableDND: isHoliday || ev.my_role === 'viewer',
            disableResize: isHoliday || ev.my_role === 'viewer',
          },
        };
      })
    );
  }, [calendarApp, events, hidden, slotOf]);

  const selectedEvent = events.find((e) => gridIdOf(e) === selectedEventId) ?? (peek && gridIdOf(peek) === selectedEventId ? peek : null);
  const [editing, setEditing] = useState<MergedCalendarEvent | null>(null);
  const [peopleOpen, setPeopleOpen] = useState(false);
  eventsRef.current = events;
  const myCalendarIds = new Set(calendars.filter((c) => c.owned).map((c) => c.calendarId));
  const busyEvents = events.filter((e) => !!e.calendar_id && myCalendarIds.has(e.calendar_id));

  return (
    <div className={`cal-page${isDark ? ' cal-dark' : ''}`}>
      <div className="cal-top">
        <h1>Calendar</h1>
        {tools && invites && writable.length > 0 && (
          <QuickAddBox onDraft={(draft) => setAddModal({ date: draft.start, allDay: draft.allDay, draft })} />
        )}
        <div className="cal-views" role="group" aria-label="View">
          {VIEWS.map((v) => (
            <button
              key={v.name}
              type="button"
              className={`${view === v.name ? 'is-on' : ''}${v.wide ? ' is-wide' : ''}`}
              aria-pressed={view === v.name}
              onClick={() => {
                controls.setView(v.name);
                setView(v.name);
              }}
              data-testid={`view-${v.name}`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <button className="cal-add-btn" onClick={() => setAddModal({ date: new Date(), allDay: false })} disabled={writable.length === 0}>
          Add schedule
        </button>
      </div>

      {undo && (
        <p className="cal-notice cal-notice-info cal-undo" role="status">
          {undo.label}
          <button type="button" className="cal-btn-secondary" onClick={undo.run} data-testid="undo">Undo</button>
        </p>
      )}
      {liveNote && <p className="cal-notice cal-notice-info">{liveNote}</p>}
      {conflictError && <p className="cal-notice cal-notice-error">{conflictError}</p>}

      <div className="cal-body">
        <aside className="cal-side" aria-label="Calendars and tools">
          <MiniMonth
            selected={shownDay}
            firstDay={localeFirstDay(locale)}
            locale={locale}
            busyDays={busyDays}
            onPick={(day) => {
              controls.setDate(Temporal.PlainDate.from(day));
              setShownDay(day);
            }}
          />

          <div className="cal-side-group">
            <div className="cal-side-head">
              <h2>Calendars</h2>
              <button type="button" className="oli-btn-icon" onClick={() => setNewOpen(true)} aria-label="New calendar" title="New calendar" data-testid="calendar-new">
                <Icon name="plus" size={16} />
              </button>
            </div>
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
            </div>
            {invites && (
              <button type="button" className="cal-tool" onClick={() => setManageOpen(true)} data-testid="manage-calendars">
                <Icon name="gear" size={16} strokeWidth={1.8} /> Manage calendars
              </button>
            )}
          </div>

          <div className="cal-side-group">
            {onScheduleWith && invites && writable.length > 0 && (
              <button type="button" className="cal-tool" onClick={() => setPeopleOpen(true)} data-testid="schedule-with-people">
                <Icon name="users" size={16} strokeWidth={1.8} /> Schedule with people
              </button>
            )}
            {tools && invites && (
              <CalendarTools
                did={invites.did}
                token={invites.token}
                events={events}
                calendars={calendars}
                onDraft={(draft) => setAddModal({ date: draft.start, allDay: draft.allDay, draft })}
                onOpen={(e) => { setPeek(e); setSelectedEventId(gridIdOf(e)); }}
                {...tools}
              />
            )}
          </div>
        </aside>

        <div className="cal-grid-wrap">
          <ScheduleXCalendar calendarApp={calendarApp} />
        </div>
      </div>

      <button
        className="cal-fab"
        aria-label="Add schedule"
        onClick={() => setAddModal({ date: new Date(), allDay: false })}
        disabled={writable.length === 0}
      >
        +
      </button>

      {addModal && (
        <AddEventModal
          initialDate={addModal.date}
          initialAllDay={addModal.allDay}
          draft={addModal.draft}
          busyEvents={busyEvents}
          onScheduleWith={onScheduleWith}
          calendars={writable}
          onSubmit={onCreate}
          onClose={() => setAddModal(null)}
        />
      )}

      {peopleOpen && onScheduleWith && invites && (
        <PeopleScheduleModal calendars={writable} did={invites.did} token={invites.token} onSubmit={onScheduleWith} onClose={() => setPeopleOpen(false)} />
      )}

      {editing && (
        <AddEventModal
          editing={editing}
          busyEvents={busyEvents}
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
