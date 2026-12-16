// Calendar prototype client — the frontend half of "do a prototype of
// calendar with both frontend and backend with websocket, explorer".
//
// REST (create/update/delete/list/analytics) goes straight to
// CalendarController in the local przma_backend clone. The live-update
// half is a separate WebSocket connection (via the "phoenix" JS client,
// matching UserSocket/CalendarChannel on the backend) — a write succeeding
// over REST is what triggers the backend to broadcast, which is what
// updates every OTHER open tab/device's screen without a refresh. Same
// "local backend clone, not the shared endpoints.ts base URL" reasoning as
// VaultContainer's LOCAL_PZDB_SYNC_BACKEND — see that file's comment.
import { Socket, Channel } from 'phoenix';
import { toSocketUrl } from '@/lib/net/secure-url';

const LOCAL_CALENDAR_BACKEND = 'http://localhost:4200';
// Live updates go over the page's own origin (wss:// when served over HTTPS)
// through the same-origin proxy — never a hardcoded ws:// address. The backend
// serves its socket at /socket/websocket and expects ?token=<Keycloak token>.
const CALENDAR_SOCKET_PATH = '/api/przma-proxy/socket';

export type CalendarEventType = 'standard' | 'meeting' | 'appointment' | 'birthday' | 'anniversary' | 'travel' | 'task' | 'personal' | 'class' | 'exam' | 'reminder' | 'holiday' | 'scientific' | 'astrological';

export interface CalendarEvent {
  id: string;
  calendar_id: string;
  title: string;
  description?: string | null;
  location?: string | null;
  start_at: string;
  end_at: string;
  all_day: boolean;
  created_by: string;
  event_type: CalendarEventType;
  recurrence_rule?: string | null;
  resource_id?: string | null;
  buffer_minutes: number;
  metadata: Record<string, unknown>;
  julian_day_number: number;
  zodiac_sign?: string | null;
  // only present on occurrences expanded by the backend (e.g. this
  // year's instance of a recurring birthday) — not on the stored row
  occurrence_date?: string;
  age?: number;
}

export class ResourceConflictError extends Error {
  constructor(public conflictingEventId: string) {
    super('resource_conflict');
  }
}

export class NotACalendarMemberError extends Error {
  constructor() {
    super('not_a_calendar_member');
  }
}

export interface CalendarMember {
  did: string;
  role: 'owner' | 'member';
}

export interface CreateEventInput {
  title: string;
  start_at: string;
  end_at: string;
  all_day?: boolean;
  location?: string;
  description?: string;
  event_type?: CalendarEventType;
  recurrence_rule?: string;
  resource_id?: string;
  buffer_minutes?: number;
  /** How the event repeats (GraphQL calendars). */
  recurrence?: { freq: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval?: number; until?: string };
  metadata?: Record<string, unknown>;
  /** Minutes before the start to remind (the GraphQL calendar); [] = no reminder. */
  reminders?: number[];
}

function authHeaders(token?: string): HeadersInit {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function throwIfConflict(res: Response): Promise<void> {
  if (res.status === 409) {
    const body = await res.json();
    throw new ResourceConflictError(body.conflicting_event_id);
  }
  if (res.status === 403) {
    throw new NotACalendarMemberError();
  }
}

export async function listEvents(
  calendarId: string,
  token?: string,
  range?: { from: string; to: string }
): Promise<CalendarEvent[]> {
  const qs = range ? `?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}` : '';
  const res = await fetch(`${LOCAL_CALENDAR_BACKEND}/api/v1/calendar/${encodeURIComponent(calendarId)}/events${qs}`, {
    headers: authHeaders(token),
  });
  await throwIfConflict(res);
  if (!res.ok) throw new Error(`listEvents failed: ${res.status}`);
  const body = await res.json();
  return body.events as CalendarEvent[];
}

export async function createEvent(calendarId: string, input: CreateEventInput, token?: string): Promise<CalendarEvent> {
  const res = await fetch(`${LOCAL_CALENDAR_BACKEND}/api/v1/calendar/${encodeURIComponent(calendarId)}/events`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(input),
  });
  await throwIfConflict(res);
  if (!res.ok) throw new Error(`createEvent failed: ${res.status}`);
  return res.json();
}

export async function updateEvent(
  calendarId: string,
  eventId: string,
  input: Partial<CreateEventInput>,
  token?: string
): Promise<CalendarEvent> {
  const res = await fetch(
    `${LOCAL_CALENDAR_BACKEND}/api/v1/calendar/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(input) }
  );
  await throwIfConflict(res);
  if (!res.ok) throw new Error(`updateEvent failed: ${res.status}`);
  return res.json();
}

export async function deleteEvent(calendarId: string, eventId: string, token?: string): Promise<void> {
  const res = await fetch(
    `${LOCAL_CALENDAR_BACKEND}/api/v1/calendar/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'DELETE', headers: authHeaders(token) }
  );
  await throwIfConflict(res);
  if (!res.ok) throw new Error(`deleteEvent failed: ${res.status}`);
}

export async function fetchAnalytics(calendarId: string, token?: string): Promise<{ day_of_week: number; event_count: number }[]> {
  const res = await fetch(`${LOCAL_CALENDAR_BACKEND}/api/v1/calendar/${encodeURIComponent(calendarId)}/analytics`, {
    headers: authHeaders(token),
  });
  await throwIfConflict(res);
  if (!res.ok) throw new Error(`fetchAnalytics failed: ${res.status}`);
  const body = await res.json();
  return body.by_day_of_week;
}

export async function listMembers(calendarId: string, token?: string): Promise<CalendarMember[]> {
  const res = await fetch(`${LOCAL_CALENDAR_BACKEND}/api/v1/calendar/${encodeURIComponent(calendarId)}/members`, {
    headers: authHeaders(token),
  });
  await throwIfConflict(res);
  if (!res.ok) throw new Error(`listMembers failed: ${res.status}`);
  const body = await res.json();
  return body.members as CalendarMember[];
}

// Only an existing member can invite another did — enforced server-side
// (see CalendarController.add_member/2); this just surfaces that call.
export async function addMember(calendarId: string, did: string, token?: string): Promise<CalendarMember> {
  const res = await fetch(`${LOCAL_CALENDAR_BACKEND}/api/v1/calendar/${encodeURIComponent(calendarId)}/members`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ did }),
  });
  await throwIfConflict(res);
  if (!res.ok) throw new Error(`addMember failed: ${res.status}`);
  return res.json();
}

/**
 * Opens the socket + joins "calendar:<calendarId>", wiring the three
 * broadcast events CalendarController sends after each REST write to the
 * given callbacks. Returns a cleanup function — call it on unmount so the
 * socket doesn't leak across navigations (same concern as any effect that
 * opens a long-lived connection).
 */
export function subscribeToCalendar(
  calendarId: string,
  token: string,
  handlers: {
    onCreated: (event: CalendarEvent) => void;
    onUpdated: (event: CalendarEvent) => void;
    onDeleted: (payload: { id: string }) => void;
    onJoinError?: (reason: string) => void;
  }
): () => void {
  const socket = new Socket(toSocketUrl(CALENDAR_SOCKET_PATH), { params: { token } });
  socket.connect();

  const channel: Channel = socket.channel(`calendar:${calendarId}`, {});
  channel.on('event_created', handlers.onCreated);
  channel.on('event_updated', handlers.onUpdated);
  channel.on('event_deleted', handlers.onDeleted);
  channel
    .join()
    .receive('error', (resp: { reason?: string }) => handlers.onJoinError?.(resp.reason ?? 'join_failed'));

  return () => {
    channel.leave();
    socket.disconnect();
  };
}
