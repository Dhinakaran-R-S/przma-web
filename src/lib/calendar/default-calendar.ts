/**
 * Which calendar new schedules go into first. One of my own calendars is made the default on the backend
 * (`setDefaultCalendar`). A calendar someone shared with me cannot be that, so choosing one is kept in this browser.
 */
const KEY = 'przma-default-calendar';
/** Told to every open card when the choice changes. */
export const DEFAULT_CHANGED = 'przma:default-calendar-changed';

export function readDefaultCalendar(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveDefaultCalendar(calendarId: string | null): void {
  try {
    if (calendarId) localStorage.setItem(KEY, calendarId);
    else localStorage.removeItem(KEY);
  } catch {
    /* it simply starts on the first calendar again */
  }
}

/** The calendar the "New schedule" window starts on. */
export function startingCalendar<T extends { calendarId: string; isDefault: boolean; owned: boolean }>(calendars: T[]): T | undefined {
  const local = readDefaultCalendar();
  return calendars.find((c) => !c.owned && c.calendarId === local) ?? calendars.find((c) => c.owned && c.isDefault) ?? calendars[0];
}
