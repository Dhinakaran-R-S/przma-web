// Individual (single-user) calendar client — the genuine
// "frontend post -> activity stream -> backend -> ADBC -> SQLite,
// read back through Explorer" flow, built on pieces that already
// exist and already work in this app:
//
//   1. REST write goes straight to IndividualCalendarController,
//      which writes the real event into this user's own SQLite file
//      via AdbcAdapter (not Postgres — see that controller's
//      moduledoc for why this one calendar type is ADBC-backed).
//   2. Separately, recordActivity (activity-log.ts) writes a local
//      AS2 "Create/Update/Delete CalendarEvent" entry to this user's
//      local pzdb "activity" table.
//   3. pushChanges (pzdb-sync-client.ts) — the SAME sync client
//      notes/files already use for real — pushes that activity
//      entry to PzdbSyncController's _bulk_docs, landing in the
//      SAME SQLite file's activity__sync table.
//   4. IndividualCalendarController.activity_analytics reads THAT
//      table via ADBC, then Explorer.
//
// Like calendar-client.ts's LOCAL_CALENDAR_BACKEND and
// VaultContainer's LOCAL_PZDB_SYNC_BACKEND, step 3 is pointed
// directly at the local backend clone rather than through
// endpoints.ts, because .env.local's NEXT_PUBLIC_PRZMA_API_URL
// points at a different, remote server for other features.
import { recordActivity } from '@/lib/pzdb/activity-log';
import { pushChanges } from '@/lib/pzdb/pzdb-sync-client';
import { vaultNameFor } from '@/lib/pzdb/vault-naming';
import { tableFromIPC } from 'apache-arrow';

const LOCAL_BACKEND = 'http://localhost:4200';

export interface IndividualCalendarEvent {
  id: string;
  title: string;
  description?: string | null;
  location?: string | null;
  start_at: string;
  end_at: string;
  all_day: number;
  event_type: string;
  recurrence_rule?: string | null;
  metadata_json: string;
  created_at: number;
  updated_at: number;
}

export interface CreateIndividualEventInput {
  title: string;
  start_at: string;
  end_at: string;
  all_day?: boolean;
  description?: string;
  location?: string;
  event_type?: string;
  recurrence_rule?: string;
  metadata?: Record<string, unknown>;
}

function authHeaders(token?: string): HeadersInit {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

// Mirrors pzdb-resolver.ts's private localTableName(vault, table) —
// duplicated rather than exported, same reasoning as VaultContainer's
// localFilesTableName (that file is never modified for local-dev wiring).
function activityTableName(vault: string): string {
  return `${vault}__activity`;
}

function activityBaseUrl(vault: string): string {
  return `${LOCAL_BACKEND}/api/v1/pzdb/${encodeURIComponent(vault)}/activity`;
}

/**
 * Logs a calendar CRUD action to the real local activity stream, then
 * immediately force-pushes it to the local backend so the flow is
 * observable right away rather than waiting for the next periodic
 * sync tick. Fire-and-forget by design (same contract as
 * logActivitySafely) — a failed activity push never blocks or fails
 * the calendar write it's describing.
 */
async function logCalendarActivity(
  did: string,
  verb: 'Create' | 'Update' | 'Delete',
  eventId: string,
  summary: string,
  token?: string
): Promise<void> {
  const vault = vaultNameFor(did);
  try {
    await recordActivity(vault, {
      type: verb,
      summary,
      objectType: 'CalendarEvent',
      objectId: eventId,
      actor: did,
    });
    await pushChanges(activityTableName(vault), activityBaseUrl(vault), token);
  } catch (err) {
    console.warn('logCalendarActivity: failed (non-fatal — calendar write already succeeded)', err);
  }
}

export async function listIndividualEvents(token?: string): Promise<IndividualCalendarEvent[]> {
  const res = await fetch(`${LOCAL_BACKEND}/api/v1/individual-calendar/events`, { headers: authHeaders(token) });
  if (!res.ok) throw new Error(`listIndividualEvents failed: ${res.status}`);
  const body = await res.json();
  return body.events as IndividualCalendarEvent[];
}

export async function createIndividualEvent(
  did: string,
  input: CreateIndividualEventInput,
  token?: string
): Promise<{ id: string }> {
  const res = await fetch(`${LOCAL_BACKEND}/api/v1/individual-calendar/events`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`createIndividualEvent failed: ${res.status}`);
  const body = await res.json();
  await logCalendarActivity(did, 'Create', body.id, `Created "${input.title}"`, token);
  return body;
}

export async function updateIndividualEvent(
  did: string,
  eventId: string,
  input: Partial<CreateIndividualEventInput>,
  token?: string
): Promise<void> {
  const res = await fetch(`${LOCAL_BACKEND}/api/v1/individual-calendar/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`updateIndividualEvent failed: ${res.status}`);
  await logCalendarActivity(did, 'Update', eventId, `Updated "${input.title ?? eventId}"`, token);
}

export async function deleteIndividualEvent(did: string, eventId: string, token?: string): Promise<void> {
  const res = await fetch(`${LOCAL_BACKEND}/api/v1/individual-calendar/events/${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  if (!res.ok) throw new Error(`deleteIndividualEvent failed: ${res.status}`);
  await logCalendarActivity(did, 'Delete', eventId, 'Deleted an event', token);
}

export async function fetchIndividualAnalytics(
  token?: string
): Promise<{ event_type: string; event_count: number }[]> {
  const res = await fetch(`${LOCAL_BACKEND}/api/v1/individual-calendar/analytics`, { headers: authHeaders(token) });
  if (!res.ok) throw new Error(`fetchIndividualAnalytics failed: ${res.status}`);
  const body = await res.json();
  return body.by_event_type;
}

export type ArrowGranularity = 'day' | 'week' | 'month' | 'year';

export interface ArrowBucket {
  bucket: string;
  event_count: number;
}

/**
 * The actual calendar data, served as real Arrow IPC (not JSON
 * re-dressed as Arrow) — same dump_ipc_stream!/1 pattern
 * files_arrow_controller.ex already uses on the backend. Bucketed by
 * day/week/month/year, computed server-side via ADBC -> Elixir ->
 * Explorer (see IndividualCalendarController.analytics_arrow/2 for
 * why the bucketing itself happens in Elixir, not inside the
 * DataFrame, before a fresh DataFrame is built for the aggregation).
 */
export async function fetchCalendarArrow(
  granularity: ArrowGranularity,
  token?: string
): Promise<ArrowBucket[]> {
  const res = await fetch(
    `${LOCAL_BACKEND}/api/v1/individual-calendar/analytics/arrow?granularity=${granularity}`,
    { headers: authHeaders(token) }
  );
  if (!res.ok) throw new Error(`fetchCalendarArrow failed: ${res.status}`);
  const buf = await res.arrayBuffer();
  const table = tableFromIPC(new Uint8Array(buf));
  return table.toArray().map((row) => ({ bucket: String(row.bucket), event_count: Number(row.event_count) }));
}

// Numbers computed from the activity stream (ADBC -> SQLite -> Explorer),
// not from the event table.
export async function fetchCalendarActivityAnalytics(
  token?: string
): Promise<{ activity_type: string; activity_count: number }[]> {
  const res = await fetch(`${LOCAL_BACKEND}/api/v1/individual-calendar/activity-analytics`, {
    headers: authHeaders(token),
  });
  if (!res.ok) throw new Error(`fetchCalendarActivityAnalytics failed: ${res.status}`);
  const body = await res.json();
  return body.calendar_activity_by_type;
}
