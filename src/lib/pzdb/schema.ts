/**
 * schema.ts
 * ──────────
 * Shared types for the local (Arrow/OPFS) and wire-protocol (CouchDB replication)
 * layers. This is the contract the rest of the codebase depends on — read this file
 * fully before touching anything else.
 *
 * SOURCE OF TRUTH: these shapes are taken directly from the documented Apache CouchDB
 * replication protocol specification (docs.couchdb.org/en/stable/replication/protocol.html).
 * If you change a field name here, you are diverging from the spec — do that
 * deliberately, not accidentally.
 */

// ── Our local row shape (one row per document REVISION, not per document) ──

/**
 * A single revision of a document, as stored in our local Arrow table and in the
 * remote Lance table. "Current state" of a document is derived by querying for the
 * latest non-deleted row per `id` — we never overwrite a row in place.
 */
export interface PzdbRow {
  /** The document ID. Recommended: a stable IRI — e.g. an ActivityStreams object
   *  ID/URI, since document IDs need to be globally stable and collision-resistant
   *  across devices. See ARCHITECTURE.md §8 for the full JSON-LD/ActivityStreams
   *  field design this schema supports. */
  id: string;

  /** This revision's identifier, e.g. "3-abc123def456". Matches CouchDB's _rev format:
   *  "<generation>-<hash>". */
  rev: string;

  /** Parsed leading integer from `rev` (e.g. 3 for "3-abc123..."). Stored separately
   *  so remote queries can filter/sort on it without string-parsing every row. */
  revGeneration: number;

  /** The immediate parent revision string, or null for a document's first revision.
   *  Used to reconstruct ancestry chains for _revs_diff / conflict detection. */
  parentRev: string | null;

  /** Tombstone flag — CouchDB deletes are soft-deletes recorded as a new revision. */
  isDeleted: boolean;

  /** Global monotonic sequence number, used for the _changes feed. Assigned by the
   *  SERVER on write — the client never invents its own seq values. Local rows that
   *  haven't been pushed yet have seq = null (see PendingWrite below). */
  seq: number | null;

  /** The JSON-LD/ActivityStreams "type" value (e.g. "Note", "Follow", "Person"),
   *  extracted as its own column purely so queries can filter by type without
   *  parsing `body` on every row. This is a QUERY-ACCELERATION COPY of what's also
   *  present in `body` — not a replacement for it. Optional/null for documents that
   *  aren't typed JSON-LD content; pzdb doesn't require every document to be
   *  ActivityStreams. See ARCHITECTURE.md §8.1. Array form (`string[]`) is allowed
   *  because JSON-LD "type" can be multivalued. */
  type: string | string[] | null;

  /** A reference to this document's JSON-LD "@context", NOT the context itself.
   *  Either the literal context URL string (e.g.
   *  "https://www.w3.org/ns/activitystreams" — the common case, needs no
   *  deduplication since it's already just a short string) or a content-addressed
   *  reference (e.g. "blake3:<hash>") into a separate, deduplicated context store,
   *  for the less common case of a custom inline @context object. Null for
   *  documents with no JSON-LD context. See ARCHITECTURE.md §8.2 for the full CAS
   *  design and why @context is deliberately NOT duplicated inline in `body`. */
  contextRef: string | null;

  /** Optional embedding vector for semantic/similarity search, computed
   *  SERVER-SIDE (never by the client — see ARCHITECTURE.md §8.4 for why) from
   *  whichever textual fields matter for this document's type (e.g. `content`,
   *  `summary`, `name`). Null until a document has been processed; not every
   *  document type needs one. Fixed length is a Lance/Arrow requirement — pick one
   *  embedding model per deployment and stick to its output dimension. */
  embedding: number[] | null;

  /** The document's actual fields, as a JSON string. Kept as an opaque blob rather
   *  than mapped to fixed columns, since JSON-LD/ActivityStreams documents are
   *  intentionally schemaless across different types — forcing fixed columns here
   *  would fight that model. `body` is the SOURCE OF TRUTH for the full document;
   *  `type` and `contextRef` above are extracted copies for fast filtering, not
   *  replacements. Parse with JSON.parse when you need the actual fields;
   *  re-stringify on write. Note: `@context` is deliberately NOT included in
   *  `body` when `contextRef` points at a deduplicated context (see §8.2) — the
   *  full document is reconstructed at read time by resolving `contextRef` and
   *  merging it back in. */
  body: string;
}

// ── Local-only bookkeeping (never sent over the wire) ──

/**
 * A local write that hasn't been confirmed by the server yet. Tracked separately from
 * PzdbRow so "what do I still need to push" is a simple query, not something derived
 * by scanning the whole table for seq === null every time.
 */
export interface PendingWrite {
  id: string;
  rev: string;
  /** Enqueued-at timestamp, ms since epoch. Used for retry/backoff bookkeeping and
   *  for surfacing "this has been stuck for a while" in future monitoring. */
  queuedAt: number;
}

/**
 * Per-table sync bookkeeping, persisted locally alongside the row data.
 */
export interface SyncCursor {
  table: string;
  /** Last `seq` value we successfully pulled from the server. Start at 0 for a
   *  never-synced table — this matches CouchDB's convention that seq 0 means
   *  "beginning of the changes feed." */
  lastPulledSeq: number;
}

// ── Wire protocol shapes (these MUST match the CouchDB replication protocol spec) ──

/**
 * Request body for POST /{db}/_revs_diff.
 * Maps each doc ID to the list of revision strings the client wants to check.
 */
export type RevsDiffRequest = Record<string, string[]>;

/**
 * Response body for POST /{db}/_revs_diff.
 * For each doc ID, lists which of the requested revisions the server does NOT have.
 */
export type RevsDiffResponse = Record<
  string,
  {
    missing: string[];
    possible_ancestors?: string[];
  }
>;

/**
 * A single document as sent in a _bulk_docs request. Per the spec, when new_edits is
 * false, the document MUST include _revisions with full ancestry so the target can
 * construct the correct revision tree instead of generating a new revision itself.
 */
export interface BulkDocsDocument {
  _id: string;
  _rev: string;
  _deleted?: boolean;
  _revisions: {
    /** The generation number of the FIRST (most recent) id in `ids`. */
    start: number;
    /** Revision hashes only (no generation prefix), most recent first. */
    ids: string[];
  };
  /** The document's own fields, spread alongside the _-prefixed metadata fields
   *  above. We keep this as a parsed object here (unlike PzdbRow.body, which keeps
   *  it as a string) because this is the actual wire shape going over HTTP as JSON. */
  [key: string]: unknown;
}

/** Request body for POST /{db}/_bulk_docs. */
export interface BulkDocsRequest {
  docs: BulkDocsDocument[];
  /** MUST be false for replication-style writes that preserve client-supplied
   *  revisions. True would tell the server to generate its own new revisions
   *  instead — not what we want for sync. */
  new_edits: false;
}

/** One entry in a _changes feed response. */
export interface ChangesFeedEntry {
  seq: number;
  id: string;
  changes: Array<{ rev: string }>;
  deleted?: boolean;
}

/** Response body for GET /{db}/_changes. */
export interface ChangesFeedResponse {
  results: ChangesFeedEntry[];
  last_seq: number;
}

// ── Small pure helpers used by both client files ──

/** Parses "3-abc123" into { generation: 3, hash: "abc123" }. */
export function parseRev(rev: string): { generation: number; hash: string } {
  const dashIndex = rev.indexOf("-");
  if (dashIndex === -1) {
    throw new Error(`parseRev: "${rev}" doesn't match the expected "<gen>-<hash>" shape`);
  }
  const generation = Number(rev.slice(0, dashIndex));
  if (Number.isNaN(generation)) {
    throw new Error(`parseRev: could not parse generation number from "${rev}"`);
  }
  return { generation, hash: rev.slice(dashIndex + 1) };
}

/** Builds a new revision string. Uses crypto.randomUUID (real, standard browser API)
 *  rather than trying to replicate CouchDB's actual content-hash algorithm — for our
 *  purposes the hash only needs to be unique, not a content hash, since we're not
 *  interoperating with a real CouchDB server, only with our own Lance-backed target. */
export function generateNextRev(parentRev: string | null): string {
  const nextGeneration = parentRev ? parseRev(parentRev).generation + 1 : 1;
  const hash = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  return `${nextGeneration}-${hash}`;
}
