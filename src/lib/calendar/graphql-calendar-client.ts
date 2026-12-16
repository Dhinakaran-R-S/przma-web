import { oneOfEachHoliday } from './holiday-list';
// Typed client for the pulled LanceDB-backed calendar backend's
// GraphQL schema — field names below are copied directly from
// lib/przma_web/graphql/types/calendar_types.ex (read, not guessed),
// camelCased per Absinthe's default naming convention (confirmed by
// that backend's own Live module doc: "calendarUpdated(calendarId)").
import { graphqlRequest } from './graphql-client';

export interface GqlCalendar {
  calendarId: string;
  ownerDid: string;
  ownerName?: string | null;
  name: string;
  calendarType: string;
  color: string;
  timezone: string;
  region: string;
  isDefault: boolean;
  myRole: string;
  status: string;
}

export interface GqlRecurrence {
  freq: string;
  interval: number;
  byDay: string[] | null;
  count: number | null;
  until: string | null;
  exdates: string[] | null;
}

export interface GqlCalendarEvent {
  kind: string;
  eventId: string;
  calendarId: string;
  ownerDid: string;
  createdBy: string;
  title: string;
  description: string | null;
  location: string | null;
  notes: string | null;
  myNote: string | null;
  color: string | null;
  category: string | null;
  scheduleType?: string | null;
  ownerName?: string | null;
  allDay: boolean;
  assignedTo: string | null;
  attachments: { cas: string; name: string | null }[];
  reminders: number[];
  recurrence: GqlRecurrence | null;
  isRecurring: boolean;
  startsAt: string;
  endsAt: string | null;
  occurrenceStart: string;
  occurrenceEnd: string | null;
  utcOffsetMin: number;
  status: string;
  myRole: string;
  editedBy: string | null;
  holidayKind: string | null;
  region: string | null;
}

export interface GqlCalendarInvite {
  calendarId: string;
  eventId: string;
  inviteeDid: string;
  rsvp: string;
  invitedBy: string;
  invitedAt: string;
  respondedAt: string | null;
}

export interface GqlCalendarShare {
  calendarId: string;
  targetType: string;
  target: string;
  role: string;
  sharedBy: string;
  status: string;
}

export interface CalendarEventInput {
  title?: string;
  description?: string;
  location?: string;
  notes?: string;
  color?: string;
  category?: string;
  scheduleType?: string;
  startsAt?: string;
  endsAt?: string;
  allDay?: boolean;
  assignedTo?: string;
  attachments?: { cas: string; name?: string }[];
  reminders?: number[];
  recurrence?: {
    freq: string;
    interval?: number;
    byDay?: string[];
    count?: number;
    until?: string;
    exdates?: string[];
  };
}

const CALENDAR_FIELDS = `calendarId ownerDid ownerName name calendarType color timezone region isDefault myRole status`;
const EVENT_FIELDS = `
  kind eventId calendarId ownerDid ownerName createdBy title description location notes myNote
  color category scheduleType allDay assignedTo attachments { cas name } reminders
  recurrence { freq interval byDay count until exdates }
  isRecurring startsAt endsAt occurrenceStart occurrenceEnd utcOffsetMin status myRole
  editedBy holidayKind region
`;

// ── queries ──────────────────────────────────────────────────────────

export async function myCalendars(token: string): Promise<GqlCalendar[]> {
  const data = await graphqlRequest<{ myCalendars: GqlCalendar[] }>(
    `query { myCalendars { ${CALENDAR_FIELDS} } }`,
    {},
    token
  );
  return data.myCalendars;
}

export async function getCalendar(calendarId: string, token: string): Promise<GqlCalendar> {
  const data = await graphqlRequest<{ calendar: GqlCalendar }>(
    `query($calendarId: String!) { calendar(calendarId: $calendarId) { ${CALENDAR_FIELDS} } }`,
    { calendarId },
    token
  );
  return data.calendar;
}

export async function calendarEvents(
  calendarId: string,
  from: string,
  to: string,
  token: string
): Promise<GqlCalendarEvent[]> {
  const data = await graphqlRequest<{ calendarEvents: GqlCalendarEvent[] }>(
    `query($calendarId: String!, $from: String!, $to: String!) {
      calendarEvents(calendarId: $calendarId, from: $from, to: $to) { ${EVENT_FIELDS} }
    }`,
    { calendarId, from, to },
    token
  );
  return data.calendarEvents;
}

export async function myAgenda(
  from: string,
  to: string,
  token: string,
  calendarIds?: string[]
): Promise<GqlCalendarEvent[]> {
  const data = await graphqlRequest<{ myAgenda: GqlCalendarEvent[] }>(
    `query($from: String!, $to: String!, $calendarIds: [String!]) {
      myAgenda(from: $from, to: $to, calendarIds: $calendarIds) { ${EVENT_FIELDS} }
    }`,
    { from, to, calendarIds: calendarIds ?? null },
    token
  );
  return oneOfEachHoliday(data.myAgenda);
}

export async function calendarShares(calendarId: string, token: string): Promise<GqlCalendarShare[]> {
  const data = await graphqlRequest<{ calendarShares: GqlCalendarShare[] }>(
    `query($calendarId: String!) {
      calendarShares(calendarId: $calendarId) { calendarId targetType target role sharedBy status }
    }`,
    { calendarId },
    token
  );
  return data.calendarShares;
}

export async function holidays(
  region: string,
  from: string,
  to: string,
  token: string
): Promise<GqlCalendarEvent[]> {
  const data = await graphqlRequest<{ holidays: GqlCalendarEvent[] }>(
    `query($region: String!, $from: String!, $to: String!) {
      holidays(region: $region, from: $from, to: $to) { ${EVENT_FIELDS} }
    }`,
    { region, from, to },
    token
  );
  return data.holidays;
}

/** The kinds of schedule the backend accepts. */
export async function scheduleTypes(token: string): Promise<string[]> {
  const data = await graphqlRequest<{ scheduleTypes: string[] | null }>(`query { scheduleTypes }`, {}, token);
  return data.scheduleTypes ?? [];
}

// ── calendar mutations ───────────────────────────────────────────────

export async function createCalendar(
  input: { name: string; calendarType?: string; color?: string; timezone?: string; region?: string },
  token: string
): Promise<GqlCalendar> {
  const data = await graphqlRequest<{ createCalendar: GqlCalendar }>(
    `mutation($name: String!, $calendarType: String, $color: String, $timezone: String, $region: String) {
      createCalendar(name: $name, calendarType: $calendarType, color: $color, timezone: $timezone, region: $region) {
        ${CALENDAR_FIELDS}
      }
    }`,
    input,
    token
  );
  return data.createCalendar;
}

export async function shareCalendarWithUser(
  calendarId: string,
  userDid: string,
  role: string,
  token: string
): Promise<GqlCalendarShare> {
  const data = await graphqlRequest<{ shareCalendarWithUser: GqlCalendarShare }>(
    `mutation($calendarId: String!, $userDid: String!, $role: String!) {
      shareCalendarWithUser(calendarId: $calendarId, userDid: $userDid, role: $role) {
        calendarId targetType target role sharedBy status
      }
    }`,
    { calendarId, userDid, role },
    token
  );
  return data.shareCalendarWithUser;
}

// ── event mutations ──────────────────────────────────────────────────

/**
 * The same moment written with this device's offset ("2026-12-08T10:00:00+05:30" instead of "...T04:30:00Z").
 * The backend keeps that offset and works out the days of a repeating event in it, and writes times in its notices with it.
 * Sent as UTC, "every month on the 1st at 02:00" in India would be counted as the last day of the month before.
 */
export function withLocalOffset(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`;
}

function localTimes(input: CalendarEventInput): CalendarEventInput {
  return {
    ...input,
    ...(input.startsAt ? { startsAt: withLocalOffset(input.startsAt) } : {}),
    ...(input.endsAt ? { endsAt: withLocalOffset(input.endsAt) } : {}),
    ...(input.recurrence?.until ? { recurrence: { ...input.recurrence, until: withLocalOffset(input.recurrence.until) } } : {}),
  };
}

export async function createEvent(
  calendarId: string,
  input: CalendarEventInput,
  token: string
): Promise<GqlCalendarEvent> {
  const data = await graphqlRequest<{ createEvent: GqlCalendarEvent }>(
    `mutation($calendarId: String!, $input: CalendarEventInput!) {
      createEvent(calendarId: $calendarId, input: $input) { ${EVENT_FIELDS} }
    }`,
    { calendarId, input: localTimes(input) },
    token
  );
  return data.createEvent;
}

export async function updateEvent(
  calendarId: string,
  eventId: string,
  input: CalendarEventInput,
  token: string
): Promise<GqlCalendarEvent> {
  const data = await graphqlRequest<{ updateEvent: GqlCalendarEvent }>(
    `mutation($calendarId: String!, $eventId: String!, $input: CalendarEventInput!) {
      updateEvent(calendarId: $calendarId, eventId: $eventId, input: $input) { ${EVENT_FIELDS} }
    }`,
    { calendarId, eventId, input: localTimes(input) },
    token
  );
  return data.updateEvent;
}

export async function cancelEvent(calendarId: string, eventId: string, token: string): Promise<boolean> {
  const data = await graphqlRequest<{ cancelEvent: boolean }>(
    `mutation($calendarId: String!, $eventId: String!) {
      cancelEvent(calendarId: $calendarId, eventId: $eventId)
    }`,
    { calendarId, eventId },
    token
  );
  return data.cancelEvent;
}

export async function inviteToEvent(
  calendarId: string,
  eventId: string,
  userDids: string[],
  token: string
): Promise<GqlCalendarInvite[]> {
  const data = await graphqlRequest<{ inviteToEvent: GqlCalendarInvite[] }>(
    `mutation($calendarId: String!, $eventId: String!, $userDids: [String!]!) {
      inviteToEvent(calendarId: $calendarId, eventId: $eventId, userDids: $userDids) {
        calendarId eventId inviteeDid rsvp invitedBy invitedAt respondedAt
      }
    }`,
    { calendarId, eventId, userDids },
    token
  );
  return data.inviteToEvent;
}

export async function rsvpEvent(
  calendarId: string,
  eventId: string,
  response: 'accepted' | 'tentative' | 'declined',
  token: string
): Promise<boolean> {
  const data = await graphqlRequest<{ rsvpEvent: boolean }>(
    `mutation($calendarId: String!, $eventId: String!, $response: String!) {
      rsvpEvent(calendarId: $calendarId, eventId: $eventId, response: $response)
    }`,
    { calendarId, eventId, response },
    token
  );
  return data.rsvpEvent;
}

export async function setPrivateNote(
  calendarId: string,
  eventId: string,
  text: string,
  token: string
): Promise<string> {
  const data = await graphqlRequest<{ setPrivateNote: string }>(
    `mutation($calendarId: String!, $eventId: String!, $text: String!) {
      setPrivateNote(calendarId: $calendarId, eventId: $eventId, text: $text)
    }`,
    { calendarId, eventId, text },
    token
  );
  return data.setPrivateNote;
}
