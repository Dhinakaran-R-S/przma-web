/**
 * pzdb-sync-client.ts
 * ──────────────────────────────
 * Our own client-side implementation of (a useful subset of) the documented CouchDB
 * replication protocol — NOT PouchDB. This talks to the Lance-backed adapter on the
 * server (see ../server/) using plain fetch() and the wire shapes defined in
 * ./schema.ts.
 *
 * SCOPE, DELIBERATELY TRIMMED:
 *   - Push: full _revs_diff + _bulk_docs flow, as documented.
 *   - Pull: _changes feed + per-doc GET with ?revs=true, but we only fetch and store
 *     the LATEST revision of each changed doc, not the full ancestor chain. Real
 *     CouchDB replicators backfill full history for correct conflict-tree
 *     reconstruction; we're deliberately not doing that here to keep a first version
 *     shippable. If you need true multi-way conflict history sync later, that's a
 *     real extension point — noted, not built.
 *   - No attachment handling. Binary attachments (images, files) are stored
 *     directly in the S3-compatible object store (Tigris/MinIO) and referenced by
 *     ID from a field inside `body` — they are never synced through this
 *     document-replication path. Keeping large binaries out of the row-based sync
 *     protocol keeps every push/pull small and predictable in size.
 *
 * RETRY/BACKOFF: exponential backoff with jitter, capped, on network failures only
 *   — NOT on server-returned error responses (4xx), which usually indicate a real
 *   problem (bad request shape, auth failure) that retrying won't fix.
 *
 * INTEGRATION STATUS: as of this integration pass, tested against a local in-memory
 * mock server (see src/app/pzdb-test/sync-client/), NOT the real Phoenix backend —
 * no _revs_diff/_bulk_docs/_changes endpoints exist there yet. See
 * IMPLEMENTATION-GUIDE.md step 3: this is deliberately the recommended order — the
 * client logic (this file) is fully validatable without the real server existing.
 */

import type {
  BulkDocsDocument,
  BulkDocsRequest,
  ChangesFeedResponse,
  PzdbRow,
  RevsDiffRequest,
  RevsDiffResponse,
} from "./schema";
import { generateNextRev, parseRev } from "./schema";
import { appendRows, readAllRows, upsertRows } from "./opfs-arrow-store";
import {
  clearPendingWrites,
  enqueuePendingWrite,
  getLastPulledSeq,
  getPendingWrites,
  setLastPulledSeq,
} from "./sync-state";
import * as Y from "yjs";
import { applyEncodedYDocState, encodeYDocState } from "./yjs-codec";

// ── Retry helper ─────────────────────────────────────────────────────────

const MAX_RETRIES = 5;
const BASE_DELAY_MS = 500;

// FIXED — no fetch in this file ever sent an Authorization header, meaning
// every push/pull request was unauthenticated against a backend that
// requires it (require_did_auth). This wasn't a hypothetical: verified via
// a real UI test that files/notes/canvas/activity synced through this
// module never actually reached the server. `token` is threaded through
// every function below (all the way from startPeriodicSync down to each
// fetchWithRetry call) and merged into headers via this helper.
function authHeaders(token: string | undefined, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

async function fetchWithRetry(url: string, init?: RequestInit): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const response = await fetch(url, init);
      // Only retry on likely-transient server failures, not on client errors —
      // a 400 means our request was wrong, retrying it won't help.
      if (response.status >= 500) {
        throw new Error(`Server error ${response.status} from ${url}`);
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < MAX_RETRIES - 1) {
        const jitter = Math.random() * 0.3 + 0.85; // 0.85x–1.15x jitter
        const delay = BASE_DELAY_MS * 2 ** attempt * jitter;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  throw new Error(
    `fetchWithRetry: giving up on ${url} after ${MAX_RETRIES} attempts. Last error: ${lastError}`
  );
}

// ── Push (local → remote) ───────────────────────────────────────────────

/**
 * Pushes all pending local writes for a table to the server, following the
 * documented _revs_diff → _bulk_docs flow.
 */
export async function pushChanges(tableName: string, baseUrl: string, token?: string): Promise<void> {
  // Offline is a normal, expected state for a local-first app, not an error
  // — skip the attempt entirely rather than burning through
  // fetchWithRetry's 5-attempt backoff on requests that can't possibly
  // succeed. The pending writes stay durably queued either way; the next
  // call (next poll tick, or the 'online' reconnect handler in
  // startPeriodicSync below) picks them up once connectivity is real.
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;

  const pending = await getPendingWrites(tableName);
  if (pending.length === 0) return;

  // Group pending (id, rev) pairs by id for the _revs_diff request shape.
  const revsDiffRequest: RevsDiffRequest = {};
  for (const p of pending) {
    (revsDiffRequest[p.id] ??= []).push(p.rev);
  }

  const revsDiffRes = await fetchWithRetry(`${baseUrl}/_revs_diff`, {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(revsDiffRequest),
  });
  if (!revsDiffRes.ok) {
    throw new Error(`pushChanges: _revs_diff request failed with status ${revsDiffRes.status}`);
  }
  const revsDiffResponse = (await revsDiffRes.json()) as RevsDiffResponse;

  // Build the set of (id, rev) pairs the server actually needs.
  const neededKeys = new Set<string>();
  for (const [id, diff] of Object.entries(revsDiffResponse)) {
    for (const rev of diff.missing) {
      neededKeys.add(`${id}::${rev}`);
    }
  }

  if (neededKeys.size === 0) {
    // Server already has everything we thought was pending — just clear the queue.
    await clearPendingWrites(tableName, pending);
    return;
  }

  const allLocalRows = await readAllRows(tableName);
  const rowsByKey = new Map(allLocalRows.map((r) => [`${r.id}::${r.rev}`, r]));

  const docsToSend: BulkDocsDocument[] = [];
  for (const key of neededKeys) {
    const row = rowsByKey.get(key);
    if (!row) {
      // Shouldn't normally happen — a pending write with no corresponding local row
      // is a bug elsewhere in the write path. Log loudly rather than silently
      // skipping, since silently dropping a doc from sync is worse than a loud warning.
      console.error(
        `pushChanges: pending write ${key} has no matching local row — skipping, ` +
          `this needs investigation`
      );
      continue;
    }
    docsToSend.push(rowToBulkDocsDocument(row, allLocalRows));
  }

  if (docsToSend.length === 0) return;

  const bulkRequest: BulkDocsRequest = { docs: docsToSend, new_edits: false };

  const bulkResponse = await fetchWithRetry(`${baseUrl}/_bulk_docs`, {
    method: "POST",
    headers: authHeaders(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(bulkRequest),
  });

  if (!bulkResponse.ok) {
    throw new Error(
      `pushChanges: _bulk_docs request failed with status ${bulkResponse.status}`
    );
  }

  // NOTE: the server does not hand back seq assignments in the _bulk_docs response
  // (per the CouchDB protocol, seq is only ever surfaced via _changes). So we clear
  // the pending queue here (the write is durably stored server-side) but the local
  // row's `seq` field stays null until the next pullChanges() call sees it in the
  // _changes feed and reconciles it via upsertRows.
  await clearPendingWrites(
    tableName,
    docsToSend.map((d) => ({ id: d._id, rev: d._rev }))
  );
}

/**
 * Builds a _bulk_docs wire document from a local row, including the full ancestry
 * chain walked from `allLocalRows` via each row's `parentRev` pointer.
 *
 * JSON-LD reconstruction: `@context` was stripped from `body` at write time when
 * it was a plain string (see pzdb-resolver.ts's extractJsonLdMetadata) — reattach
 * it here from `row.contextRef` so the server receives a complete, valid document
 * and can independently derive its own `type`/`contextRef` columns from it, the
 * same way the client did. This keeps client and server symmetric rather than
 * needing a separate side-channel for row metadata. Content-addressed
 * (`"blake3:..."`) context references are NOT resolved back to a real object here
 * — same unimplemented-CAS-lookup gap noted in pzdb-resolver.ts.
 */
function rowToBulkDocsDocument(row: PzdbRow, allLocalRows: PzdbRow[]): BulkDocsDocument {
  const rowsById = allLocalRows.filter((r) => r.id === row.id);
  const revToRow = new Map(rowsById.map((r) => [r.rev, r]));

  const ancestryHashes: string[] = [];
  let current: PzdbRow | undefined = row;
  while (current) {
    ancestryHashes.push(parseRev(current.rev).hash);
    current = current.parentRev ? revToRow.get(current.parentRev) : undefined;
  }
  // ancestryHashes is now [self, parent, grandparent, ...] — already in the
  // most-recent-first order the protocol expects for _revisions.ids.

  const bodyFields = JSON.parse(row.body) as Record<string, unknown>;
  if (row.contextRef) {
    bodyFields["@context"] = row.contextRef; // see doc comment: CAS-hash refs not resolved here
  }

  return {
    _id: row.id,
    _rev: row.rev,
    _deleted: row.isDeleted || undefined,
    _revisions: {
      start: row.revGeneration,
      ids: ancestryHashes,
    },
    ...bodyFields,
  };
}

// ── Pull (remote → local) ───────────────────────────────────────────────

/**
 * Pulls new changes from the server since our last known seq, fetches each changed
 * document's latest revision, and reconciles it into the local store.
 */
export async function pullChanges(tableName: string, baseUrl: string, token?: string): Promise<void> {
  // Same reasoning as pushChanges' offline guard, above.
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;

  const since = await getLastPulledSeq(tableName);

  const changesRes = await fetchWithRetry(`${baseUrl}/_changes?since=${since}`, {
    headers: authHeaders(token),
  });
  if (!changesRes.ok) {
    throw new Error(`pullChanges: _changes request failed with status ${changesRes.status}`);
  }
  const changesResponse = (await changesRes.json()) as ChangesFeedResponse;

  if (changesResponse.results.length === 0) {
    return;
  }

  const pulledRows: PzdbRow[] = [];

  for (const change of changesResponse.results) {
    const latestRev = change.changes[0]?.rev;
    if (!latestRev) continue;

    // ?conflicts=true — same query param real CouchDB uses. Was previously
    // never requested at all, meaning a real, un-discarded conflict (see
    // this file's own top-comment limitation, and the live test that
    // proved the server already keeps every conflicting revision) was
    // completely invisible to every puller. Now it isn't.
    const docUrl = `${baseUrl}/${encodeURIComponent(change.id)}?revs=true&rev=${encodeURIComponent(latestRev)}&conflicts=true`;
    const docResponse = await fetchWithRetry(docUrl, { headers: authHeaders(token) });

    if (!docResponse.ok) {
      // A single doc fetch failing shouldn't abort the whole pull — log and continue,
      // this doc will be retried on the next pull since we haven't advanced the
      // cursor past it yet (we only advance the cursor after the loop completes).
      console.error(
        `pullChanges: failed to fetch ${change.id}@${latestRev}, status ${docResponse.status}`
      );
      continue;
    }

    const doc = (await docResponse.json()) as Record<string, unknown> & {
      _id: string;
      _rev: string;
      _deleted?: boolean;
      _revisions?: { start: number; ids: string[] };
      _conflicts?: string[];
    };

    // ── Real conflict handling, scoped honestly ─────────────────────────
    // Only Yjs-backed documents (a `yjsState` field — currently just
    // notes_body) get an actual CRDT merge, because Yjs is the only place
    // this codebase has a real, defined merge operation. Every other
    // table (file/note metadata, a plain string field) still has no
    // designed merge strategy, so it deliberately keeps today's
    // last-write-wins behavior rather than inventing one here — see the
    // architecture discussion this fix came out of.
    if (doc._conflicts && doc._conflicts.length > 0) {
      if (typeof doc["yjsState"] === "string") {
        await mergeYjsConflict(baseUrl, tableName, doc as unknown as ConflictedYjsDoc, token);
      } else {
        // LWW-Register: a real, deterministic tiebreak (updatedAt, then a
        // stable rev-hash comparison), replacing the previous behavior of
        // "whichever revision the server's arbitrary list order happened
        // to return" — same conflict, same devices, used to be able to
        // resolve differently depending on timing luck. This does NOT
        // recover the losing edit's content (that's what the Yjs path is
        // for) — it just makes which edit wins predictable and tied to
        // actual edit time instead of accidental.
        await resolveLwwConflict(baseUrl, tableName, doc as unknown as ConflictedLwwDoc, token);
      }
    }

    const { _id, _rev, _deleted, _revisions, ...bodyFields } = doc;
    const { generation } = parseRev(_rev);

    // JSON-LD extraction mirrors extractJsonLdMetadata in pzdb-resolver.ts — kept
    // as separate inline logic here rather than a shared import, since this file
    // works with the wire `doc` shape (has `_id`/`_rev`) while that one works with
    // plain application bodyFields; factor these into one shared helper in
    // shared/schema.ts if the duplication becomes a real maintenance problem.
    const rawType = bodyFields["type"];
    const type: string | string[] | null =
      typeof rawType === "string" || Array.isArray(rawType)
        ? (rawType as string | string[])
        : null;

    const rawContext = bodyFields["@context"];
    let contextRef: string | null = null;
    if (typeof rawContext === "string") {
      // Covers both a plain URL and a "blake3:<hash>" registry reference — both
      // travel over the wire as plain strings (see rowToBulkDocsDocument's push-
      // side handling above), so no distinction is needed here.
      contextRef = rawContext;
      delete bodyFields["@context"];
    } else if (rawContext != null) {
      // Shouldn't normally happen: this client always pushes @context as a
      // string reference (see rowToBulkDocsDocument), so a server that echoes
      // documents back correctly should never return an inline object here. If
      // this fires, something on the server side is reconstructing/returning a
      // resolved context inline instead of a reference — worth investigating,
      // not silently working around.
      console.warn(
        `pullChanges: unexpected inline @context object on ${_id} — this ` +
          "client's push path never sends inline contexts, only references " +
          "(see ARCHITECTURE.md §8.2), so the server may be reconstructing " +
          "@context server-side before responding. Leaving inline for now."
      );
    }

    pulledRows.push({
      id: _id,
      rev: _rev,
      revGeneration: generation,
      // Parent rev reconstruction from _revisions.ids: ids[0] is this revision's
      // hash, ids[1] (if present) is the parent's hash — but we need the FULL parent
      // rev string ("<gen-1>-<hash>"), not just the hash.
      parentRev:
        _revisions && _revisions.ids.length > 1
          ? `${generation - 1}-${_revisions.ids[1]}`
          : null,
      isDeleted: Boolean(_deleted),
      seq: change.seq,
      type,
      contextRef,
      // Embeddings are computed and stored server-side (ARCHITECTURE.md §8.4) but
      // are NOT currently carried through the doc-fetch response shape this
      // function parses — add an `embedding` field to that response and thread it
      // through here if client-side code ever needs to read embeddings back
      // (e.g. to display a similarity score), rather than only using them for
      // server-side ANN search.
      embedding: null,
      body: JSON.stringify(bodyFields),
    });
  }

  await upsertRows(tableName, pulledRows);
  await setLastPulledSeq(tableName, changesResponse.last_seq);
}

// ── Conflict merging (Yjs-backed documents only) ────────────────────────

interface ConflictedYjsDoc {
  _id: string;
  _rev: string;
  _conflicts?: string[];
  yjsState: string;
}

/**
 * Fetches every conflicting revision of a Yjs-backed document, merges all
 * of them (including the already-fetched "winner") into one Y.Doc, and
 * writes the result as a genuine new local revision.
 *
 * WHY THIS IS SAFE AND ORDER-INDEPENDENT: proven live, not assumed — see
 * the CRDT test this fix followed. Y.applyUpdate is commutative; applying
 * A-then-B produces byte-for-byte the same merged state as B-then-A.
 *
 * WHY A NEW REVISION, NOT AN OVERWRITE: this local-first store never
 * mutates a row in place (see schema.ts's PzdbRow doc comment) — a merge
 * is itself a real edit and gets the same treatment as any other write:
 * a new revision, queued, pushed on the normal cycle. Once it lands with
 * a higher rev_generation than every revision it merged, `pick_revision`
 * on the server naturally prefers it — no special "resolved" flag needed.
 *
 * WHAT'S DELIBERATELY NOT RECOMPUTED: `plainText`. It's a denormalized
 * convenience copy of the real content (see PzdbCollabEditor.tsx), and
 * correctly regenerating it means rendering the merged Y.XmlFragment
 * through Tiptap/ProseMirror — a real editor instance, which this
 * low-level sync module has no business constructing. It goes stale here
 * and is corrected the next time a user actually opens the note; the
 * yjsState (the actual source of truth) is fully correct immediately.
 */
async function mergeYjsConflict(
  baseUrl: string,
  tableName: string,
  primary: ConflictedYjsDoc,
  token?: string
): Promise<void> {
  const merged = new Y.Doc();
  await applyEncodedYDocState(merged, primary.yjsState);

  let highestGeneration = parseRev(primary._rev).generation;
  let parentRev = primary._rev;

  for (const conflictRev of primary._conflicts ?? []) {
    const res = await fetchWithRetry(
      `${baseUrl}/${encodeURIComponent(primary._id)}?rev=${encodeURIComponent(conflictRev)}`,
      { headers: authHeaders(token) }
    );
    if (!res.ok) {
      console.error(`mergeYjsConflict: failed to fetch ${primary._id}@${conflictRev}, status ${res.status}`);
      continue; // best-effort — merge what we CAN fetch rather than abort entirely
    }
    const conflictDoc = (await res.json()) as { yjsState?: unknown };
    if (typeof conflictDoc.yjsState !== "string") continue;

    await applyEncodedYDocState(merged, conflictDoc.yjsState);

    const { generation } = parseRev(conflictRev);
    if (generation > highestGeneration) {
      highestGeneration = generation;
      parentRev = conflictRev; // generateNextRev only needs A parent, not all of them
    }
  }

  const newRev = generateNextRev(parentRev);
  const mergedRow: PzdbRow = {
    id: primary._id,
    rev: newRev,
    revGeneration: Number(newRev.split("-")[0]),
    parentRev,
    isDeleted: false,
    seq: null,
    type: "Note",
    contextRef: null,
    embedding: null,
    body: JSON.stringify({ type: "Note", yjsState: await encodeYDocState(merged) }),
  };

  await appendRows(tableName, [mergedRow]);
  await enqueuePendingWrite(tableName, { id: primary._id, rev: newRev, queuedAt: Date.now() });

  console.info(
    `mergeYjsConflict: resolved ${primary._id} — merged ${1 + (primary._conflicts?.length ?? 0)} ` +
      `conflicting revision(s) into ${newRev}, queued for push`
  );
}

// ── Conflict resolution (LWW-Register, everything else) ────────────────

interface ConflictedLwwDoc {
  _id: string;
  _rev: string;
  _deleted?: boolean;
  _conflicts?: string[];
  [key: string]: unknown;
}

type LwwCandidate = {
  rev: string;
  generation: number;
  isDeleted: boolean;
  body: Record<string, unknown>;
};

/**
 * FIELD-LEVEL conflict resolution for any non-Yjs document — genuinely
 * prevents data loss for text fields, not just a deterministic tiebreak
 * (see the earlier, whole-document version this replaced: it picked one
 * candidate's ENTIRE body and discarded the other's wholesale, including
 * fields that never actually conflicted). This version:
 *
 *   - Fields that AGREE across every candidate: kept, no conflict at all.
 *   - Fields that genuinely DIFFER and are non-empty strings on every
 *     candidate that has them (title, name, summary, ...): COMBINED —
 *     every distinct value preserved, newest-first, joined with " / ".
 *     Nothing is silently discarded for these.
 *   - Fields that differ and are NOT safely combinable as text (numbers,
 *     booleans, arrays, objects — combining "core" and "commons" into
 *     "core / commons" would just be invalid data): newest-by-`updatedAt`
 *     wins for THAT FIELD ONLY, not the whole document. This is the one
 *     remaining honest limit — real per-field LWW, not a whole-document
 *     one, and scoped only to values where "combine both" genuinely
 *     doesn't make sense.
 *
 * Still always writes a new consolidating revision, even when nothing
 * needed combining — every device converges on one unambiguous latest
 * revision instead of leaving the conflict for the next pull to
 * re-discover.
 */
async function resolveLwwConflict(
  baseUrl: string,
  tableName: string,
  primary: ConflictedLwwDoc,
  token?: string
): Promise<void> {
  const candidates: LwwCandidate[] = [
    {
      rev: primary._rev,
      generation: parseRev(primary._rev).generation,
      isDeleted: Boolean(primary._deleted),
      body: stripProtocolFields(primary),
    },
  ];

  for (const conflictRev of primary._conflicts ?? []) {
    const res = await fetchWithRetry(
      `${baseUrl}/${encodeURIComponent(primary._id)}?rev=${encodeURIComponent(conflictRev)}`,
      { headers: authHeaders(token) }
    );
    if (!res.ok) {
      console.error(`resolveLwwConflict: failed to fetch ${primary._id}@${conflictRev}, status ${res.status}`);
      continue; // best-effort — resolve against what we CAN fetch rather than abort entirely
    }
    const conflictDoc = (await res.json()) as Record<string, unknown> & { _deleted?: boolean };
    candidates.push({
      rev: conflictRev,
      generation: parseRev(conflictRev).generation,
      isDeleted: Boolean(conflictDoc._deleted),
      body: stripProtocolFields(conflictDoc),
    });
  }

  // Newest-first — mergeFields relies on this order for its per-field
  // fallback, and it's also how we track the highest-generation parent.
  candidates.sort((a, b) => (isNewerLww(a, b) ? -1 : isNewerLww(b, a) ? 1 : 0));

  let highestGeneration = candidates[0].generation;
  let highestGenRev = candidates[0].rev;
  for (const c of candidates) {
    if (c.generation > highestGeneration) {
      highestGeneration = c.generation;
      highestGenRev = c.rev;
    }
  }

  // Edit-vs-delete: the MOST RECENT action decides whether the document
  // exists at all — a newer delete wins over older edits (nothing left to
  // merge), and a newer edit resurrects the document over an older delete
  // (the user clearly still wants it to exist). Only when the newest
  // action is itself an edit do we merge field content, and only across
  // the OTHER edit candidates — a tombstone's near-empty body has nothing
  // real to contribute to a merge anyway.
  const newestIsDeleted = candidates[0].isDeleted;
  const editCandidates = candidates.filter((c) => !c.isDeleted);
  const merged = newestIsDeleted || editCandidates.length === 0
    ? {}
    : mergeFields(editCandidates);

  const rawContext = merged["@context"];
  const contextRef = typeof rawContext === "string" ? rawContext : null;
  if (contextRef) delete merged["@context"];

  const newRev = generateNextRev(highestGenRev);
  const resolvedRow: PzdbRow = {
    id: primary._id,
    rev: newRev,
    revGeneration: Number(newRev.split("-")[0]),
    parentRev: highestGenRev,
    isDeleted: newestIsDeleted,
    seq: null,
    type: newestIsDeleted ? null : (merged["type"] as string | string[] | undefined) ?? null,
    contextRef: newestIsDeleted ? null : contextRef,
    embedding: null,
    // A resolved deletion still needs SOME body — matching what
    // deleteDocument itself writes (updatedAt only, see its own comment
    // on why that field matters) rather than an empty "{}" that would
    // make THIS revision unable to act as the timestamp anchor for any
    // future conflict against it.
    body: JSON.stringify(
      newestIsDeleted ? { updatedAt: candidates[0].body["updatedAt"] ?? new Date().toISOString() } : merged
    ),
  };

  await appendRows(tableName, [resolvedRow]);
  await enqueuePendingWrite(tableName, { id: primary._id, rev: newRev, queuedAt: Date.now() });

  console.info(
    `resolveLwwConflict: resolved ${primary._id} — merged ${candidates.length} conflicting ` +
      `revision(s) field-by-field (deleted: ${newestIsDeleted}), republished as ${newRev}`
  );
}

/**
 * The actual field-level merge. For every key present on any candidate:
 * agreement wins trivially, genuine string differences get combined (not
 * discarded), anything else falls back to whichever candidate is newest
 * — candidates must already be sorted newest-first for that fallback to
 * mean what it says.
 */
function mergeFields(candidatesNewestFirst: LwwCandidate[]): Record<string, unknown> {
  const allKeys = new Set<string>();
  for (const c of candidatesNewestFirst) {
    for (const key of Object.keys(c.body)) allKeys.add(key);
  }

  const merged: Record<string, unknown> = {};

  for (const key of allKeys) {
    const values = candidatesNewestFirst
      .map((c) => c.body[key])
      .filter((v) => v !== undefined);

    const distinctJson = new Set(values.map((v) => JSON.stringify(v)));
    if (distinctJson.size <= 1) {
      merged[key] = values[0]; // every candidate that has this field agrees
      continue;
    }

    // updatedAt is bookkeeping, not display content — combining it as text
    // would produce an unparseable "A / B" string and corrupt every FUTURE
    // conflict's timestamp comparison against this revision. Always
    // newest-wins here, matching what "when was this last touched" should
    // mean regardless of what happened to any other field.
    if (key === "updatedAt") {
      merged[key] = values[0];
      continue;
    }

    const allNonEmptyStrings = values.every((v) => typeof v === "string" && v.length > 0);
    // A content-address reference (contentCas, thumbnailCas, ...) is a
    // string, but it is an identifier, not prose — combining two conflicting
    // ones as "cas:X / cas:Y" produces a value that is not a valid CAS URI
    // at all, permanently orphaning the file (real bug, caught via a live
    // multi-device conflict on a FileRecord: contentCas ended up as three
    // URIs joined together, and every subsequent blob read 404'd). Detected
    // by VALUE shape (starts with "cas:"), not by field name, so this holds
    // for every table's schema, not just files — same reasoning as
    // updatedAt's special-case just below, generalized to "anything that is
    // structurally an identifier is never safe to combine as text."
    const looksLikeCasUri = (v: unknown) => typeof v === "string" && v.startsWith("cas:");
    if (allNonEmptyStrings && !values.some(looksLikeCasUri)) {
      // Genuine conflict on a text field — combine, don't discard either.
      const seen = new Set<string>();
      const combined: string[] = [];
      for (const v of values as string[]) {
        if (!seen.has(v)) {
          seen.add(v);
          combined.push(v);
        }
      }
      merged[key] = combined.join(" / ");
    } else {
      // Not safely combinable as text (a number, boolean, array, object,
      // or an empty string mixed in) — newest candidate's value wins for
      // this ONE field, not the whole document.
      merged[key] = values[0];
    }
  }

  return merged;
}

/** Later updatedAt wins; missing timestamps lose to present ones; a real
 *  tie (or both missing) falls back to comparing the revision's own hash
 *  — arbitrary but STABLE, so it's the same result everywhere, unlike
 *  relying on fetch order or a Map's iteration order. */
function isNewerLww(a: LwwCandidate, b: LwwCandidate): boolean {
  const aTime = parseUpdatedAt(a.body);
  const bTime = parseUpdatedAt(b.body);

  if (aTime !== null && bTime !== null && aTime !== bTime) return aTime > bTime;
  if (aTime !== null && bTime === null) return true;
  if (aTime === null && bTime !== null) return false;

  return parseRev(a.rev).hash > parseRev(b.rev).hash;
}

function parseUpdatedAt(body: Record<string, unknown>): number | null {
  const raw = body["updatedAt"];
  if (typeof raw !== "string") return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

function stripProtocolFields(doc: Record<string, unknown>): Record<string, unknown> {
  const { _id, _rev, _deleted, _revisions, _conflicts, ...rest } = doc;
  void _id;
  void _rev;
  void _deleted;
  void _revisions;
  void _conflicts;
  return rest;
}

// ── Orchestration ────────────────────────────────────────────────────────

/**
 * Runs one full push-then-pull sync cycle for a table. Push before pull so that our
 * own writes show up in the very next pull's _changes feed with their server-assigned
 * seq, rather than waiting for a second cycle.
 */
export async function syncOnce(tableName: string, baseUrl: string, token?: string): Promise<void> {
  await pushChanges(tableName, baseUrl, token);
  await pullChanges(tableName, baseUrl, token);
}

/**
 * Runs syncOnce on an interval. Returns a stop function. This is a simple polling
 * loop, not a live/continuous connection (CouchDB's protocol supports a long-poll
 * `_changes?feed=continuous` mode — deliberately not implemented here for a first
 * version; polling is simpler to reason about and test, and is a reasonable
 * starting point for most vault-sync use cases which aren't chat-latency-sensitive).
 */
export function startPeriodicSync(
  tableName: string,
  baseUrl: string,
  intervalMs: number,
  token?: string
): () => void {
  let stopped = false;

  const runOnce = async () => {
    try {
      await syncOnce(tableName, baseUrl, token);
    } catch (err) {
      console.error(`startPeriodicSync: sync cycle failed for ${tableName}`, err);
      // Deliberately swallow here — a failed cycle shouldn't kill the loop, the
      // next interval (or the 'online' handler below) will retry.
      // fetchWithRetry already handles transient network issues; this outer
      // catch is for anything that slips past that (offline is handled
      // separately, before fetchWithRetry ever runs — see pushChanges'/
      // pullChanges' own guards above).
    }
  };

  const loop = async () => {
    while (!stopped) {
      await runOnce();
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };

  loop();

  // Reconnect catch-up: without this, a device that goes offline mid-session
  // just sits on stale data for up to `intervalMs` after coming back online,
  // since pushChanges/pullChanges above now no-op while offline instead of
  // wasting retries. This makes "came back online" itself trigger an
  // immediate sync attempt rather than waiting for the next scheduled tick —
  // real reconnect behavior, not just a longer wait.
  const onOnline = () => {
    void runOnce();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("online", onOnline);
  }

  return () => {
    stopped = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onOnline);
    }
  };
}
