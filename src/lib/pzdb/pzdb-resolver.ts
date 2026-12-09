/**
 * pzdb-resolver.ts
 * ─────────────────
 * The single public entry point for app code. Everything else in src/lib/pzdb/ is an
 * implementation detail this file wires together. App code should only ever import
 * from this file, not from opfs-arrow-store.ts, sync-state.ts, namespace-registry.ts,
 * or pzdb-sync-client.ts directly.
 *
 * `pzdb://` ADDRESS SHAPE (our own convention, not a real URI scheme browsers
 * dispatch on — see pzdb-sync/ARCHITECTURE.md):
 *   pzdb://<vault>/<table>
 *
 * Every table is local-first: reads and writes always go to the local OPFS/Arrow
 * store immediately, and a background sync process pushes/pulls against the server
 * independently. Callers never need to specify "local" or "remote" — that distinction
 * is handled entirely inside this module.
 *
 * REMOTE ENDPOINT: this module no longer decides where sync traffic goes —
 *   endpoints.ts does, for every capability at once. Mock vs. real backend is
 *   an environment variable (NEXT_PUBLIC_PZDB_BACKEND), so nothing in this
 *   file changes when the real _revs_diff/_bulk_docs/_changes routes land.
 */

import { readLatestRows, readAllRows, appendRows } from "./opfs-arrow-store";
import { enqueuePendingWrite } from "./sync-state";
import { pullChanges, pushChanges, startPeriodicSync, syncOnce } from "./pzdb-sync-client";
import { registerContext, resolveContext } from "./namespace-registry";
import { generateNextRev } from "./schema";
import { pzdbSyncBaseUrl, hasRemote } from "./endpoints";
import type { PzdbRow } from "./schema";

interface ParsedPzdbAddress {
  vault: string;
  table: string;
}

function parsePzdbAddress(address: string): ParsedPzdbAddress {
  const url = new URL(address);
  if (url.protocol !== "pzdb:") {
    throw new Error(`parsePzdbAddress: expected "pzdb://", got "${url.protocol}"`);
  }
  const segments = [url.hostname, ...url.pathname.split("/").filter(Boolean)];
  if (segments.length !== 2) {
    throw new Error(
      `parsePzdbAddress: expected "pzdb://<vault>/<table>", got: ${address}`
    );
  }
  return { vault: segments[0], table: segments[1] };
}

/** Internal: table names are namespaced by vault so different vaults' data never
 *  collides in the shared OPFS/sync-state namespace. */
function localTableName(vault: string, table: string): string {
  return `${vault}__${table}`;
}

// ── Reads ────────────────────────────────────────────────────────────────

/**
 * Returns the current (latest, non-deleted) documents for a table, with bodies
 * parsed back into plain objects.
 *
 * JSON-LD / ActivityStreams reconstruction (see ARCHITECTURE.md §8.2): if a row
 * has a `contextRef`, this resolves it back to a real `@context` value via the
 * vault's namespace registry (see namespace-registry.ts) and reattaches it. Plain
 * URL contexts resolve instantly (no lookup); content-addressed ones resolve
 * against local, already-synced data — this works fully offline once the registry
 * table itself has synced at least once. If a content-addressed reference can't be
 * resolved yet (registry entry hasn't synced to this device), `@context` is left
 * as the raw `"blake3:..."` string rather than silently omitted, so callers can
 * detect the unresolved state instead of getting a document that looks valid but
 * isn't.
 */
export async function readDocuments(
  pzdbAddress: string
): Promise<Array<{ id: string; rev: string } & Record<string, unknown>>> {
  const { vault, table } = parsePzdbAddress(pzdbAddress);
  const rows = await readLatestRows(localTableName(vault, table));
  const results = [];
  for (const row of rows) {
    const bodyFields = JSON.parse(row.body) as Record<string, unknown>;
    if (row.contextRef) {
      const resolved = await resolveContext(vault, row.contextRef);
      // Falls back to the raw ref if resolution came back null (not yet synced
      // locally) — see this function's doc comment for why that's deliberate.
      bodyFields["@context"] = resolved ?? row.contextRef;
    }
    results.push({ id: row.id, rev: row.rev, ...bodyFields });
  }
  return results;
}

/** The newest revision of every document, deletions included (backups and restores need them). */
export async function readLatestIncludingDeleted(
  pzdbAddress: string
): Promise<Array<{ id: string; rev: string; deleted: boolean; body: Record<string, unknown> }>> {
  const { vault, table } = parsePzdbAddress(pzdbAddress);
  const latest = new Map<string, PzdbRow>();
  for (const row of await readAllRows(localTableName(vault, table))) {
    const seen = latest.get(row.id);
    if (!seen || row.revGeneration > seen.revGeneration) latest.set(row.id, row);
  }
  return [...latest.values()].map((row) => ({
    id: row.id,
    rev: row.rev,
    deleted: row.isDeleted,
    body: JSON.parse(row.body) as Record<string, unknown>,
  }));
}

// ── Writes ───────────────────────────────────────────────────────────────

/**
 * Pulls `type` and `@context` out of a document's fields for storage in their own
 * PzdbRow columns (see ARCHITECTURE.md §8.1–§8.2). Returns the remaining body with
 * `@context` stripped (type is left in place in the body too — see the row-level
 * comment on why `type` is a copy, not a move).
 *
 * Inline object/array @context values are registered in the vault's namespace
 * registry (see namespace-registry.ts) — a real local write, not a stub.
 */
async function extractJsonLdMetadata(
  vault: string,
  bodyFields: Record<string, unknown>
): Promise<{
  type: string | string[] | null;
  contextRef: string | null;
  storedBody: Record<string, unknown>;
}> {
  const rawType = bodyFields["type"];
  const type: string | string[] | null =
    typeof rawType === "string" || Array.isArray(rawType) ? (rawType as string | string[]) : null;

  const rawContext = bodyFields["@context"];
  let contextRef: string | null = null;
  const storedBody = { ...bodyFields };

  if (typeof rawContext === "string") {
    // Plain URL context — store as-is, no registry involved.
    contextRef = rawContext;
    delete storedBody["@context"];
  } else if (rawContext != null) {
    // Inline object/array context — register it in the vault's namespace registry
    // (a reserved pzdb table — see namespace-registry.ts) and store just the
    // reference. registerContext is idempotent: registering the same context
    // twice (even from different devices, once synced) is a cheap no-op.
    contextRef = await registerContext(vault, rawContext);
    delete storedBody["@context"];
  }

  return { type, contextRef, storedBody };
}

/**
 * Creates a new revision for a document (either a first write or an update — pass
 * the document's current known rev as `expectedParentRev` for updates, or omit it
 * for a brand-new document). Writing does NOT push to the server synchronously —
 * it writes locally and enqueues the write for the next sync cycle, so this
 * function returns quickly even if the network is unavailable (offline-first).
 */
export async function writeDocument(
  pzdbAddress: string,
  id: string,
  bodyFields: Record<string, unknown>,
  expectedParentRev: string | null = null
): Promise<{ rev: string }> {
  const { vault, table } = parsePzdbAddress(pzdbAddress);
  const tableName = localTableName(vault, table);

  const newRev = generateNextRev(expectedParentRev);

  const { type, contextRef, storedBody } = await extractJsonLdMetadata(vault, bodyFields);

  const row: PzdbRow = {
    id,
    rev: newRev,
    revGeneration: expectedParentRev
      ? Number(newRev.split("-")[0])
      : 1,
    parentRev: expectedParentRev,
    isDeleted: false,
    seq: null, // assigned by the server on successful push
    type,
    contextRef,
    embedding: null, // computed server-side — see ARCHITECTURE.md §8.4
    body: JSON.stringify(storedBody),
  };

  await appendRows(tableName, [row]);
  await enqueuePendingWrite(tableName, { id, rev: newRev, queuedAt: Date.now() });
  pushSoon(vault, table, tableName);

  return { rev: newRev };
}

/** Soft-deletes a document by writing a new tombstone revision. Tombstones carry
 *  no type/context/embedding — there's no meaningful content left to describe.
 *
 *  `updatedAt` IS still included, though — the one field a tombstone genuinely
 *  needs. Without it, resolveLwwConflict (pzdb-sync-client.ts) can't compare
 *  an edit-vs-delete conflict by real time at all: it silently falls back to
 *  an arbitrary-but-stable hash tiebreak instead, meaning whether your edit
 *  or someone else's deletion wins would have nothing to do with which one
 *  actually happened more recently. A real, previously-missed gap. */
export async function deleteDocument(
  pzdbAddress: string,
  id: string,
  currentRev: string
): Promise<{ rev: string }> {
  const { vault, table } = parsePzdbAddress(pzdbAddress);
  const tableName = localTableName(vault, table);

  const newRev = generateNextRev(currentRev);

  const row: PzdbRow = {
    id,
    rev: newRev,
    revGeneration: Number(newRev.split("-")[0]),
    parentRev: currentRev,
    isDeleted: true,
    seq: null,
    type: null,
    contextRef: null,
    embedding: null,
    body: JSON.stringify({ updatedAt: new Date().toISOString() }),
  };

  await appendRows(tableName, [row]);
  await enqueuePendingWrite(tableName, { id, rev: newRev, queuedAt: Date.now() });
  pushSoon(vault, table, tableName);

  return { rev: newRev };
}

// ── Sync ─────────────────────────────────────────────────────────────────

/** Builds the remote base URL for a vault+table. Mock vs. real is decided in
 *  ONE place — see endpoints.ts — so switching backends is an env var, not an
 *  edit here. */
function remoteBaseUrl(vault: string, table: string): string {
  return pzdbSyncBaseUrl(vault, table);
}

/**
 * Fire-and-forget push, called right after a local write/delete instead of
 * waiting for the next periodic sync tick (SyncStatusBar's startSync polls
 * every 10s — see its own comment on why that alone isn't the best design).
 * Same "local-first must never block on network" reasoning as
 * syncFileBlob/syncPendingBlobs in files-vault.ts: the write already
 * succeeded locally and is durably queued (enqueuePendingWrite already ran),
 * so a failed push here just leaves it pending for the next periodic cycle
 * to retry — never a reason to fail the write itself.
 */
function pushSoon(vault: string, table: string, tableName: string): void {
  if (!hasRemote("pzdbSync")) return;
  pushChanges(tableName, remoteBaseUrl(vault, table)).catch((err) => {
    console.warn(`pushSoon: immediate push failed for ${tableName}, will retry on next sync cycle`, err);
  });
}

/** Runs one push-then-pull sync cycle immediately. Useful for "sync now" UI actions
 *  or right after app startup. */
export async function syncNow(pzdbAddress: string, token?: string): Promise<void> {
  if (!hasRemote("pzdbSync")) return;
  const { vault, table } = parsePzdbAddress(pzdbAddress);
  await syncOnce(localTableName(vault, table), remoteBaseUrl(vault, table), token);
}

/** Starts background periodic sync for a table. Returns a stop function — call it
 *  when the relevant screen/component unmounts to avoid leaking sync loops. */
export function startSync(pzdbAddress: string, intervalMs: number = 30_000, token?: string): () => void {
  if (!hasRemote("pzdbSync")) return () => {};
  const { vault, table } = parsePzdbAddress(pzdbAddress);
  return startPeriodicSync(
    localTableName(vault, table),
    remoteBaseUrl(vault, table),
    intervalMs,
    token
  );
}

// Thin pzdb://-address wrappers for callers who want push/pull separately rather
// than the combined syncNow (e.g. "push immediately on write, but only pull on a
// slower timer"). Kept as wrappers rather than re-exporting pushChanges/pullChanges
// directly so every public function in this file takes a pzdb:// address, not a raw
// tableName+baseUrl pair — one consistent calling convention for all of client code.
export async function pushDocuments(pzdbAddress: string, token?: string): Promise<void> {
  if (!hasRemote("pzdbSync")) return;
  const { vault, table } = parsePzdbAddress(pzdbAddress);
  await pushChanges(localTableName(vault, table), remoteBaseUrl(vault, table), token);
}

export async function pullDocuments(pzdbAddress: string, token?: string): Promise<void> {
  if (!hasRemote("pzdbSync")) return;
  const { vault, table } = parsePzdbAddress(pzdbAddress);
  await pullChanges(localTableName(vault, table), remoteBaseUrl(vault, table), token);
}
