// Date/time helpers for the Schedule-X calendar screen, extracted from
// ScheduleXCalendarScreen.tsx unchanged (apart from taking the timezone as a
// defaulted parameter) so the all-day and week-start logic can be unit tested
// without rendering a calendar.
//
// Side-effect import, not a named import: @schedule-x/calendar's own bundled
// code references a bare GLOBAL `Temporal`. Importing the named `{ Temporal }`
// export instead would create a SECOND, separate class and break
// `instanceof Temporal.PlainDate` across the two instances. This patches
// globalThis.Temporal once so every caller resolves to the identical classes.
import 'temporal-polyfill/global';

// The IANA zone the browser itself is set to (e.g. "Asia/Kolkata").
export const BROWSER_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function isoToZoned(iso: string, timezone: string): Temporal.ZonedDateTime {
  return Temporal.Instant.from(iso).toZonedDateTimeISO(timezone);
}

// All-day events reach us in two shapes: holidays/server-made events at
// exactly UTC midnight (a date label, not a moment), and events made by the
// add modal at LOCAL midnight (a real instant). Slicing the UTC date off the
// second kind puts the event on the previous day for anyone east of UTC
// (e.g. 00:00 in Asia/Kolkata is 18:30Z the day before). So: exact UTC
// midnight is read as a plain date, anything else is converted to the
// viewer's timezone first.
export function allDayDate(iso: string, timezone: string = BROWSER_TIMEZONE): Temporal.PlainDate {
  const instant = Temporal.Instant.from(iso);
  const utc = instant.toZonedDateTimeISO('UTC');
  const isUtcMidnight = utc.hour === 0 && utc.minute === 0 && utc.second === 0 && utc.millisecond === 0;
  return isUtcMidnight ? utc.toPlainDate() : instant.toZonedDateTimeISO(timezone).toPlainDate();
}

// Written back at local midnight, matching what the add modal saves, so a
// dragged all-day event round-trips onto the same day through allDayDate.
export function temporalToIso(
  t: Temporal.ZonedDateTime | Temporal.PlainDate,
  timezone: string = BROWSER_TIMEZONE
): string {
  if (t instanceof Temporal.PlainDate) return t.toZonedDateTime(timezone).toInstant().toString();
  return t.toInstant().toString();
}

// Google's first-day-of-week follows the locale (Sunday in the US, Monday
// across most of Europe). Intl.Locale.getWeekInfo returns 1=Mon..7=Sun, the
// same numbering Schedule-X's firstDayOfWeek uses; fall back to Monday where
// the browser doesn't implement it.
export function localeFirstDay(locale: string): 1 | 2 | 3 | 4 | 5 | 6 | 7 {
  try {
    const loc = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const day = loc.getWeekInfo?.().firstDay ?? loc.weekInfo?.firstDay;
    if (day && day >= 1 && day <= 7) return day as 1 | 2 | 3 | 4 | 5 | 6 | 7;
  } catch {
    // fall through
  }
  return 1;
}

// Open the time grid scrolled to about an hour before "now", like the
// phone app, instead of at midnight.
export function initialScrollTime(): string {
  const hour = Math.max(0, new Date().getHours() - 1);
  return `${String(hour).padStart(2, '0')}:00`;
}
