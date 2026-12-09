/**
 * sync-state.ts
 * ───────────────
 * Tracks two things per table, persisted in OPFS as plain JSON (not Arrow — this is
 * small, frequently-updated metadata, not row data, so a JSON blob is the right tool
 * here rather than forcing everything through the columnar format):
 *
 *   1. SyncCursor — the last `seq` we successfully pulled from the server
 *   2. PendingWrite[] — local writes not yet confirmed pushed
 *
 * Kept in its own file so opfs-arrow-store.ts stays purely about row data, and this
 * file stays purely about "what still needs to happen." Separating these two
 * concerns makes each one easier to test in isolation (see TESTING-GUIDE.md).
 */

import type { PendingWrite, SyncCursor } from "./schema";
import { runExclusive } from "./opfs-arrow-store";

function opfsSyncStateFileName(tableName: string): string {
  return `pzdb__${tableName}__sync-state.json`;
}

// Same read-then-write race as opfs-arrow-store.ts's appendRows/upsertRows
// (see that file's runExclusive doc comment) — every write here is also a
// read-whole-file-then-write-whole-file sequence, so two concurrent calls
// against the SAME table's sync state need the same serialization. A
// distinct lock-key suffix keeps this queue independent from the Arrow
// table's own lock — they're different files, no reason to block each other.
function lockKey(tableName: string): string {
  return `${tableName}__sync-state`;
}

interface SyncStateFile {
  cursor: SyncCursor;
  pending: PendingWrite[];
}

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle> {
  return navigator.storage.getDirectory();
}

async function readSyncState(tableName: string): Promise<SyncStateFile> {
  const root = await getOpfsRoot();

  try {
    const handle = await root.getFileHandle(opfsSyncStateFileName(tableName));
    const file = await handle.getFile();
    const text = await file.text();
    return JSON.parse(text) as SyncStateFile;
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotFoundError") {
      // No sync state yet — this table has never been synced. Default to seq 0,
      // matching CouchDB's convention that seq 0 means "beginning of the feed."
      return { cursor: { table: tableName, lastPulledSeq: 0 }, pending: [] };
    }
    throw err;
  }
}

async function writeSyncState(tableName: string, state: SyncStateFile): Promise<void> {
  const root = await getOpfsRoot();
  const handle = await root.getFileHandle(opfsSyncStateFileName(tableName), {
    create: true,
  });
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(state));
  await writable.close();
}

// ── Public API ───────────────────────────────────────────────────────────

export async function getLastPulledSeq(tableName: string): Promise<number> {
  const state = await readSyncState(tableName);
  return state.cursor.lastPulledSeq;
}

export async function setLastPulledSeq(tableName: string, seq: number): Promise<void> {
  await runExclusive(lockKey(tableName), async () => {
    const state = await readSyncState(tableName);
    state.cursor.lastPulledSeq = seq;
    await writeSyncState(tableName, state);
  });
}

export async function getPendingWrites(tableName: string): Promise<PendingWrite[]> {
  const state = await readSyncState(tableName);
  return state.pending;
}

/** Call this immediately after a local write, before attempting to push it. */
export async function enqueuePendingWrite(
  tableName: string,
  write: PendingWrite
): Promise<void> {
  await runExclusive(lockKey(tableName), async () => {
    const state = await readSyncState(tableName);
    // Dedupe: if this exact id+rev is already pending, don't add it twice.
    const alreadyPending = state.pending.some(
      (p) => p.id === write.id && p.rev === write.rev
    );
    if (!alreadyPending) {
      state.pending.push(write);
      await writeSyncState(tableName, state);
    }
  });
}

/** Call this after the server has confirmed a batch of writes via _bulk_docs. */
export async function clearPendingWrites(
  tableName: string,
  confirmed: Array<{ id: string; rev: string }>
): Promise<void> {
  await runExclusive(lockKey(tableName), async () => {
    const state = await readSyncState(tableName);
    const confirmedKeys = new Set(confirmed.map((c) => `${c.id}::${c.rev}`));
    state.pending = state.pending.filter(
      (p) => !confirmedKeys.has(`${p.id}::${p.rev}`)
    );
    await writeSyncState(tableName, state);
  });
}
