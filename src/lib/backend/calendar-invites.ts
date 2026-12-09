/**
 * calendar-invites.ts
 * ───────────────────
 * Inviting people to a calendar event and answering an invitation.
 *
 * From the backend's schema (calendar_types.ex): an invite's `rsvp` is
 * pending | accepted | tentative | declined; `response` for rsvpEvent is one
 * of the last three; inviting needs the calendar's owner or an editor.
 */
import { callOperation } from './gql';
import type { CalendarInvite } from './operations.generated';
import { normalizeDid } from './chat';

export type { CalendarInvite };

export const RSVP_RESPONSES = ['accepted', 'tentative', 'declined'] as const;
export type RsvpResponse = (typeof RSVP_RESPONSES)[number];

const notNull = <T>(v: T | null | undefined): v is T => v != null;

export async function listInvites(calendarId: string, eventId: string, token: string): Promise<CalendarInvite[]> {
  return ((await callOperation('eventInvites', { calendarId, eventId }, token)) ?? []).filter(notNull);
}

/** Invites people by username or DID. Entries that are not valid names are rejected, not skipped silently. */
export async function inviteToEvent(calendarId: string, eventId: string, names: string[], token: string): Promise<CalendarInvite[]> {
  const userDids = names.map((n) => normalizeDid(n));
  const bad = names.filter((_, i) => userDids[i] === null);
  if (bad.length > 0) throw new Error(`not a valid username: ${bad.join(', ')}`);
  if (userDids.length === 0) throw new Error('enter at least one username');
  return ((await callOperation('inviteToEvent', { calendarId, eventId, userDids: userDids as string[] }, token)) ?? []).filter(notNull);
}

export async function rsvpEvent(calendarId: string, eventId: string, response: RsvpResponse, token: string): Promise<boolean> {
  return (await callOperation('rsvpEvent', { calendarId, eventId, response }, token)) ?? false;
}

export async function removeInvite(calendarId: string, eventId: string, userDid: string, token: string): Promise<boolean> {
  return (await callOperation('removeInvite', { calendarId, eventId, userDid }, token)) ?? false;
}

/** Splits "ann, bob  carol" into names. */
export function splitNames(input: string): string[] {
  return input.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}
