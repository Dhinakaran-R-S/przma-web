/**
 * calendar-manage.ts
 * ──────────────────
 * Looking after calendars themselves: renaming, archiving, who they are shared
 * with, and skipping one occurrence of a repeating event.
 *
 * From the backend's schema (calendar_types.ex): only a calendar's owner can
 * rename, archive or share it; roles for a share are viewer | editor; sharing with
 * a circle needs the owner to be a member of that circle; the default calendar
 * cannot be archived. `setDefaultCalendar` moves the default to another of my own calendars.
 */
import { callOperation } from './gql';
import { normalizeDid } from './chat';
import type { Calendar, CalendarShare } from './operations.generated';

export type { Calendar, CalendarShare };

export const SHARE_ROLES = ['viewer', 'editor'] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];

const notNull = <T>(v: T | null | undefined): v is T => v != null;

export const isCalendarOwner = (c: Pick<Calendar, 'myRole'>): boolean => c.myRole === 'owner';

export async function listCalendars(token: string): Promise<Calendar[]> {
  return ((await callOperation('myCalendars', {}, token)) ?? []).filter(notNull);
}

export async function listShares(calendarId: string, token: string): Promise<CalendarShare[]> {
  return ((await callOperation('calendarShares', { calendarId }, token)) ?? []).filter(notNull);
}

export interface CalendarChanges {
  name?: string;
  /** A #rrggbb color. */
  color?: string;
  timezone?: string;
  region?: string;
}

/** Changes only the fields given; a name may not be blanked out and a color must be #rrggbb. */
export async function updateCalendar(calendarId: string, changes: CalendarChanges, token: string): Promise<Calendar> {
  const name = changes.name?.trim();
  if (changes.name !== undefined && !name) throw new Error('a calendar needs a name');
  if (changes.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(changes.color)) throw new Error('the color must look like #2b6cb0');
  const made = await callOperation(
    'updateCalendar',
    {
      calendarId,
      ...(name ? { name } : {}),
      ...(changes.color ? { color: changes.color } : {}),
      ...(changes.timezone ? { timezone: changes.timezone } : {}),
      ...(changes.region ? { region: changes.region } : {}),
    },
    token
  );
  if (!made) throw new Error('updateCalendar returned nothing');
  return made;
}

export async function setDefaultCalendar(calendarId: string, token: string): Promise<Calendar> {
  const made = await callOperation('setDefaultCalendar', { calendarId }, token);
  if (!made) throw new Error('setDefaultCalendar returned nothing');
  return made;
}

export async function archiveCalendar(calendarId: string, token: string): Promise<boolean> {
  return (await callOperation('archiveCalendar', { calendarId }, token)) ?? false;
}

/** Shares with a person by username or DID. */
export async function shareWithUser(calendarId: string, who: string, role: ShareRole, token: string): Promise<CalendarShare> {
  const userDid = normalizeDid(who);
  if (!userDid) throw new Error('enter a username or a full DID (letters, numbers, . _ - only)');
  const made = await callOperation('shareCalendarWithUser', { calendarId, userDid, role }, token);
  if (!made) throw new Error('shareCalendarWithUser returned nothing');
  return made;
}

export async function shareWithCircle(calendarId: string, circleId: string, role: ShareRole, token: string): Promise<CalendarShare> {
  const made = await callOperation('shareCalendarWithCircle', { calendarId, circleId, role }, token);
  if (!made) throw new Error('shareCalendarWithCircle returned nothing');
  return made;
}

/** Stops sharing with one person or one circle (never both in one call). */
export async function unshare(calendarId: string, target: { userDid: string } | { circleId: string }, token: string): Promise<boolean> {
  return (await callOperation('unshareCalendar', { calendarId, ...target }, token)) ?? false;
}

/** Skips one occurrence of a repeating event. `occurrenceStart` is that occurrence's own start. */
export async function skipOccurrence(calendarId: string, eventId: string, occurrenceStart: string, token: string): Promise<boolean> {
  return (await callOperation('skipOccurrence', { calendarId, eventId, occurrenceStart }, token)) ?? false;
}

/** A note on an event that only the signed-in person can see. An empty text clears it. */
export async function savePrivateNote(calendarId: string, eventId: string, text: string, token: string): Promise<void> {
  await callOperation('setPrivateNote', { calendarId, eventId, text }, token);
}
