/**
 * opfs-arrow-store.ts
 * ─────────────────────
 * WHAT THIS FILE IS:
 *   The local persistence layer. Every row is a PzdbRow (see ./schema.ts) —
 *   one row per document revision, stored as an Arrow table serialized to IPC bytes,
 *   persisted as a single file per logical table in OPFS.
 *
 * DESIGN CHOICE — read/rewrite whole file per write, not an append log:
 *   For a first version, every write reads the current table, adds/updates rows in
 *   memory, and rewrites the whole file. This is simple and correct. It is NOT the
 *   most efficient approach for tables with thousands of frequent writes — at that
 *   point you'd want an append-only log file plus periodic compaction instead of
 *   rewrite-on-every-write. Noted as a known scaling limit, not fixed here — profile
 *   real usage before optimizing this; premature compaction logic adds real
 *   complexity you may never need.
 *
 * DEPENDENCIES: apache-arrow only. `tableFromArrays`, `tableToIPC`, and `tableFromIPC`
 *   are documented Arrow JS functions — verify their exact signatures against
 *   whatever apache-arrow version is actually installed, since Arrow JS has changed
 *   its top-level function set across major versions before.
 */

import { tableFromArrays, tableFromIPC, tableToIPC, type Table } from "apache-arrow";
import type { PzdbRow } from "./schema";

// ── Per-table write serialization ───────────────────────────────────────────
//
// appendRows/upsertRows (and cas.ts's own put/deref) are each a
// read-then-write sequence: read the whole table, compute a new row list in
// memory, write the whole table back. Two such sequences racing on the SAME
// table is a real, observed bug (found via a real UI test — creating two
// notes in quick succession lost one's title): both reads see the same
// "before" state, both writes compute from that stale state, and whichever
// write lands last silently overwrites the other's change instead of
// merging with it. runExclusive queues same-table operations so a
// read-modify-write sequence always sees the previous one's result, never a
// stale snapshot. Different tables never block each other.
//
// CROSS-TAB — the in-memory `tableLocks` Map below only ever serializes
// within ONE tab/worker's JS heap; it was a no-op across two tabs of the
// same table (a second, real version of the exact lost-write bug above,
// just across tabs instead of within one). Fixed by wrapping the same
// queue in a `navigator.locks` (Web Locks API) request keyed by table
// name — that API is explicitly designed to coordinate exactly this,
// across tabs/workers of the same origin, and is why it's layered on top
// of (not instead of) the existing in-memory queue rather than replacing
// it: a named Web Lock already queues same-tab callers too, but keeping
// both means the in-memory fallback below still gives same-tab safety on
// the handful of browsers/contexts (e.g. some older WebKit, or a
// locked-down embedder) where `navigator.locks` is unavailable.

const tableLocks = new Map<string, Promise<unknown>>();

// BOUNDED WAIT — the server side of this app has the exact same shape
// of problem: AdbcAdapter's connection pool used to retry forever
// waiting for a free slot, with no ceiling and no feedback to the
// caller if the pool stayed saturated. Fixed there with a max wait
// (adbc_max_wait_ms) that fails fast instead of hanging indefinitely.
// This is the same fix, same reasoning, applied here: without it, one
// stuck write (a hung OPFS call, a tab that froze mid-write) would
// block every OTHER queued write to this table — same-tab via
// tableLocks, cross-tab via the Web Lock — forever, silently, with no
// way for a caller to know it's stuck rather than just slow.
const DEFAULT_LOCK_WAIT_MS = 10_000;

class LockWaitTimeoutError extends Error {
  constructor(tableName: string, waitedMs: number) {
    super(`runExclusive: timed out after ${waitedMs}ms waiting for the "${tableName}" table lock — a prior write may be stuck`);
    this.name = "LockWaitTimeoutError";
  }
}

function runExclusiveLocal<T>(tableName: string, fn: () => Promise<T>): Promise<T> {
  const previous = tableLocks.get(tableName) ?? Promise.resolve();
  const run = previous.then(fn, fn); // run fn after the previous op settles, whether it succeeded or failed
  tableLocks.set(
    tableName,
    run.catch(() => {}) // never let one failed op break the queue for the next one
  );
  return run;
}

// Races the queued/locked run against a timeout. This does NOT cancel
// the underlying operation (Promises can't be cancelled, and the next
// queued caller still needs it to eventually settle) — it only stops
// THIS caller from waiting on it forever, same "no cancellation, the
// rest keep running in the background" tradeoff concurrency.ts's
// mapWithConcurrency already makes elsewhere in this codebase.
function withLockWaitTimeout<T>(tableName: string, run: Promise<T>, maxWaitMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LockWaitTimeoutError(tableName, maxWaitMs)), maxWaitMs);
  });

  return Promise.race([run, timeout]).finally(() => clearTimeout(timer));
}

export function runExclusive<T>(
  tableName: string,
  fn: () => Promise<T>,
  maxWaitMs: number = DEFAULT_LOCK_WAIT_MS
): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) {
    // No Web Locks API available — same-tab safety only (see note above).
    return withLockWaitTimeout(tableName, runExclusiveLocal(tableName, fn), maxWaitMs);
  }

  // lib.dom.d.ts types LockGrantedCallback as returning T synchronously,
  // not Promise<T> — but the real Web Locks API spec explicitly supports
  // (and awaits) an async/Promise-returning callback, flattening it the
  // same way any Promise executor flattens a Promise it resolves with.
  // The cast below matches the real runtime behavior; it's a lib.dom.d.ts
  // typing gap, not a type error being silenced.
  const run = navigator.locks.request(
    `pzdb-table-lock:${tableName}`,
    () => runExclusiveLocal(tableName, fn)
  ) as Promise<T>;

  return withLockWaitTimeout(tableName, run, maxWaitMs);
}

// ── OPFS file naming ────────────────────────────────────────────────────────

function opfsFileName(tableName: string): string {
  return `pzdb__${tableName}.arrow`;
}

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle> {
  // navigator.storage.getDirectory() is a real, standard OPFS entry point. Confirm
  // current browser support for whatever browsers you actually target — historically
  // Safari/WebKit has lagged Chromium/Firefox here.
  return navigator.storage.getDirectory();
}

// ── Read ─────────────────────────────────────────────────────────────────

/**
 * Reads all rows (all revisions, not just latest) for a table. Returns an empty
 * array if the table doesn't exist locally yet — that's a normal "never synced"
 * state, not an error.
 */
export async function readAllRows(tableName: string): Promise<PzdbRow[]> {
  const root = await getOpfsRoot();
  const fileName = opfsFileName(tableName);

  let file: File;
  try {
    const handle = await root.getFileHandle(fileName);
    file = await handle.getFile();
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotFoundError") {
      return [];
    }
    throw err;
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) return [];

  const table = await tableFromIPC(bytes);
  return arrowTableToRows(table);
}

/**
 * Returns only the latest (winning) revision per document ID, excluding deleted
 * documents. This is what most app code should actually query — `readAllRows` is
 * mainly for the sync layer, which needs full revision history.
 */
export async function readLatestRows(tableName: string): Promise<PzdbRow[]> {
  const all = await readAllRows(tableName);
  const latestById = new Map<string, PzdbRow>();

  for (const row of all) {
    const existing = latestById.get(row.id);
    if (!existing || row.revGeneration > existing.revGeneration) {
      latestById.set(row.id, row);
    }
  }

  return Array.from(latestById.values()).filter((row) => !row.isDeleted);
}

// ── Write ────────────────────────────────────────────────────────────────

/**
 * Adds new rows (new revisions) to the local table. Rows are keyed by (id, rev) —
 * if a row with the same id+rev already exists, it's left untouched (revisions are
 * immutable once written; if you need to "change" a document, write a new revision
 * with an incremented generation instead of mutating an existing row).
 */
export async function appendRows(tableName: string, newRows: PzdbRow[]): Promise<void> {
  if (newRows.length === 0) return;

  await runExclusive(tableName, async () => {
    const existing = await readAllRows(tableName);
    const existingKeys = new Set(existing.map((r) => `${r.id}::${r.rev}`));

    const toAdd = newRows.filter((r) => !existingKeys.has(`${r.id}::${r.rev}`));
    if (toAdd.length === 0) return;

    const merged = [...existing, ...toAdd];
    await writeAllRows(tableName, merged);
  });
}

/**
 * Overwrites the entire local table with the given rows. Used internally by
 * appendRows, and directly by the sync layer when reconciling after a pull.
 */
async function writeAllRows(tableName: string, rows: PzdbRow[]): Promise<void> {
  const root = await getOpfsRoot();
  const fileHandle = await root.getFileHandle(opfsFileName(tableName), { create: true });
  const writable = await fileHandle.createWritable();

  const arrowTable = rowsToArrowTable(rows);
  const ipcBytes = tableToIPC(arrowTable, "stream");

  // tableToIPC's Uint8Array is typed against ArrayBufferLike (which admits
  // SharedArrayBuffer), but FileSystemWritableFileStream.write() requires a
  // real, non-shared ArrayBuffer — a real type mismatch against the
  // currently-installed lib.dom.d.ts, not a style preference. Copying into a
  // fresh ArrayBuffer is the correct fix, not a cast: a cast would compile but
  // could still hand OPFS a SharedArrayBuffer-backed view at runtime.
  const owned = new Uint8Array(ipcBytes.byteLength);
  owned.set(ipcBytes);

  await writable.write(owned);
  await writable.close();
}

// Exposed for the sync layer, which needs to overwrite specific rows' seq values
// after a successful push (see pzdb-sync-client.ts).
export { writeAllRows };

/**
 * Reconciles rows pulled from the server into the local table. Unlike appendRows
 * (which SKIPS a row if id+rev already exists, because local revisions are treated
 * as immutable once written), this UPDATES the existing row when id+rev matches.
 *
 * Why this needs to exist separately from appendRows: a row we wrote locally before
 * pushing has seq = null (no server-assigned sequence yet). When that same id+rev
 * comes back from a _changes pull after a successful push, it arrives WITH a real
 * seq value — we want to adopt the server's authoritative copy at that point, not
 * silently ignore it because "we already have this rev."
 */
export async function upsertRows(tableName: string, pulledRows: PzdbRow[]): Promise<void> {
  if (pulledRows.length === 0) return;

  await runExclusive(tableName, async () => {
    const existing = await readAllRows(tableName);
    const existingByKey = new Map(existing.map((r) => [`${r.id}::${r.rev}`, r]));

    for (const pulled of pulledRows) {
      existingByKey.set(`${pulled.id}::${pulled.rev}`, pulled);
    }

    await writeAllRows(tableName, Array.from(existingByKey.values()));
  });
}

// ── Arrow <-> PzdbRow conversion ────────────────────────────────────────────

/**
 * Converts an array of PzdbRow objects into an Arrow Table.
 *
 * NULL HANDLING NOTE: `parentRev`, `seq`, `type`, `contextRef`, and `embedding` can
 * all be null (first revision has no parent; unpushed local writes have no
 * server-assigned seq yet; not every document is typed JSON-LD content; embeddings
 * are computed server-side and absent until then — see ARCHITECTURE.md §8). Passing
 * `null` in the input arrays to `tableFromArrays` is expected to produce a nullable
 * Arrow column with those positions masked as null — verify this against your
 * installed apache-arrow version's actual null-handling behavior before trusting it
 * with real data; this is exactly the kind of detail that's worth a quick unit test
 * (see TESTING-GUIDE.md) rather than assuming from this comment.
 *
 * TYPE COLUMN NOTE: `type` can be a string, a string array, or null (JSON-LD "type"
 * is sometimes multivalued). Stored here as a JSON-stringified value so the column
 * has one consistent Arrow type (Utf8) regardless of which shape a given row uses —
 * parse it back out with JSON.parse on read (see arrowTableToRows below). This is a
 * pragmatic simplification, not a claim that it's the most storage-efficient
 * possible representation.
 *
 * EMBEDDING COLUMN NOTE: stored here as a JSON-stringified number array for the
 * same reason as `type` — this keeps opfs-arrow-store.ts simple and consistent for
 * a first version. A proper fixed-size Arrow FixedSizeList vector column would be
 * more efficient and would let Arrow-side tooling reason about the vector directly,
 * but that requires all rows in the table to agree on a fixed embedding dimension
 * up front — worth doing once you've settled on one embedding model, not before.
 */
function rowsToArrowTable(rows: PzdbRow[]): Table {
  return tableFromArrays({
    id: rows.map((r) => r.id),
    rev: rows.map((r) => r.rev),
    revGeneration: rows.map((r) => r.revGeneration),
    parentRev: rows.map((r) => r.parentRev),
    isDeleted: rows.map((r) => r.isDeleted),
    seq: rows.map((r) => r.seq),
    type: rows.map((r) => (r.type === null ? null : JSON.stringify(r.type))),
    contextRef: rows.map((r) => r.contextRef),
    embedding: rows.map((r) => (r.embedding === null ? null : JSON.stringify(r.embedding))),
    body: rows.map((r) => r.body),
  });
}

/** Converts an Arrow Table back into an array of plain PzdbRow objects. */
function arrowTableToRows(table: Table): PzdbRow[] {
  const rows: PzdbRow[] = [];
  for (const row of table) {
    rows.push({
      id: row.id as string,
      rev: row.rev as string,
      revGeneration: row.revGeneration as number,
      parentRev: (row.parentRev as string | null) ?? null,
      isDeleted: row.isDeleted as boolean,
      seq: (row.seq as number | null) ?? null,
      type: row.type ? (JSON.parse(row.type as string) as string | string[]) : null,
      contextRef: (row.contextRef as string | null) ?? null,
      embedding: row.embedding ? (JSON.parse(row.embedding as string) as number[]) : null,
      body: row.body as string,
    });
  }
  return rows;
}
