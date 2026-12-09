/**
 * activity-log.ts
 * ─────────────────
 * A real, local ActivityStreams feed — "what happened in this vault" — built
 * entirely on pzdb-resolver.ts, same AS2 type/@context pattern verified in
 * system-check's ActivityStreams section (plain-URL @context, nested
 * actor/object as id-only stubs, not embedded).
 *
 * This is NOT the federation/outbox layer sync_worker.rs implements
 * (push_activity, pull_inbox, /api/v1/social/sync/*) — that's server-facing
 * and needs the real backend. This is the LOCAL log: every write here stays
 * on-device unless something later chooses to push it, same separation
 * files-vault.ts already draws between local storage and syncFileBlob.
 */

import { readDocuments, writeDocument } from "./pzdb-resolver";

export type ActivityVerb =
  | "Share"
  | "Create"
  | "Update"
  | "Delete"
  | "Upload"
  | "Send"
  | "Join"
  | "Leave";

export interface ActivityEntry {
  id: string;
  rev: string;
  type: ActivityVerb;
  summary: string;
  objectType: string; // "Note" | "FileRecord" | ...
  objectId: string;
  actor: string; // did
  createdAt: string;
}

function activityAddress(vault: string): string {
  return `pzdb://${vault}/activity`;
}

/** Records one local activity. Fire-and-forget from the caller's point of
 *  view — never blocks or fails the action it's logging (see callers). */
export async function recordActivity(
  vault: string,
  entry: Omit<ActivityEntry, "id" | "rev" | "createdAt">
): Promise<void> {
  const id = crypto.randomUUID();
  await writeDocument(activityAddress(vault), id, {
    type: entry.type,
    "@context": "https://www.w3.org/ns/activitystreams",
    summary: entry.summary,
    object: { id: entry.objectId, type: entry.objectType },
    actor: { id: entry.actor, type: "Person" },
    createdAt: new Date().toISOString(),
  });
}

/**
 * Takes a file's name out of earlier entries, for when that file is encrypted:
 * the log is stored in the clear, so it must not keep naming it.
 */
export async function redactFileName(vault: string, name: string): Promise<number> {
  const quoted = `"${name}"`;
  const docs = await readDocuments(activityAddress(vault));
  let changed = 0;
  for (const d of docs) {
    const summary = (d.summary as string | undefined) ?? "";
    if (!summary.includes(quoted)) continue;
    const { id, rev, ...rest } = d;
    await writeDocument(activityAddress(vault), id, { ...rest, summary: summary.split(quoted).join("an encrypted file") } as never, rev as string);
    changed += 1;
  }
  return changed;
}

/** Reads the feed, newest first. */
export async function listActivity(vault: string, limit = 50): Promise<ActivityEntry[]> {
  const docs = await readDocuments(activityAddress(vault));
  return docs
    .map((d) => ({
      id: d.id,
      rev: d.rev as string,
      type: d.type as ActivityVerb,
      summary: (d.summary as string) ?? "",
      objectType: (d.object as { type?: string } | undefined)?.type ?? "",
      objectId: (d.object as { id?: string } | undefined)?.id ?? "",
      actor: (d.actor as { id?: string } | undefined)?.id ?? "",
      createdAt: (d.createdAt as string) ?? "",
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** Wraps an action so its own failure never blocks the caller — logging a
 *  note creation shouldn't be able to break note creation. */
export function logActivitySafely(
  vault: string,
  entry: Omit<ActivityEntry, "id" | "rev" | "createdAt">
): void {
  void recordActivity(vault, entry).catch((err) => {
    console.warn("activity-log: failed to record activity (non-fatal)", err);
  });
}
