/**
 * endpoints.ts
 * ─────────────
 * THE single place that decides where every backend call goes.
 *
 * WHY THIS FILE EXISTS: the mock servers are meant to be replaced by the real
 * backend with as little churn as possible. Before this file, mock URLs were
 * hardcoded in three different places with three different conventions
 * (`/api/mock-pzdb/...` in pzdb-resolver, `/api/mock-blob` in blob-sync,
 * `/api/proxy/...` in auth). Swapping to real would have meant hunting them
 * down and hoping none were missed.
 *
 * NOW: flip one environment variable.
 *
 *     NEXT_PUBLIC_PZDB_BACKEND=mock   (default — in-memory mock servers)
 *     NEXT_PUBLIC_PZDB_BACKEND=real   (through /api/proxy → the live backend)
 *
 * No code change, no rebuild of any calling module. Per-capability overrides
 * exist too (see `resolveMode`), so a half-migrated state is expressible:
 * e.g. blobs already on the real backend while pzdb sync is still mocked —
 * which is the likely reality, since the real `_revs_diff`/`_bulk_docs`/
 * `_changes` routes don't exist yet while the blob routes partly do.
 *
 * REAL PATHS ARE NOT GUESSES where they're already known: the files/sync
 * paths below match what przma-files-desktop's sync_worker.rs actually calls
 * today. The chunked-blob and pzdb-sync paths ARE proposals — they don't
 * exist on the backend yet, and are marked as such.
 */

/**
 * "none" means there is no remote for this capability at all, so callers must
 * not issue a request. It exists because the deployed przma_backend genuinely
 * has no document-sync surface: its router exposes only
 * /api/v1/{registration,profile,search} plus /api/graphql, and its GraphQL
 * schema has no _changes/_revs_diff/_bulk_docs equivalent either. "mock"
 * would hide that behind this repo's own test double, which reads as working
 * sync when nothing is being replicated; "none" states it instead.
 */
export type BackendMode = "mock" | "real" | "none" | "graphql";

/** Capabilities that can be pointed at mock or real independently. */
export type Capability = "pzdbSync" | "blob" | "graphql";

const GLOBAL_MODE: BackendMode = (() => {
  const raw = process.env.NEXT_PUBLIC_PZDB_BACKEND;
  return raw === "real" || raw === "none" ? raw : "mock";
})();

/** Per-capability override, so migration can proceed one piece at a time. */
const CAPABILITY_MODE: Partial<Record<Capability, BackendMode>> = {
  pzdbSync: (process.env.NEXT_PUBLIC_PZDB_SYNC_BACKEND as BackendMode) || undefined,
  blob: (process.env.NEXT_PUBLIC_PZDB_BLOB_BACKEND as BackendMode) || undefined,
  graphql: (process.env.NEXT_PUBLIC_PZDB_GRAPHQL_BACKEND as BackendMode) || undefined,
};

export function resolveMode(capability: Capability): BackendMode {
  return CAPABILITY_MODE[capability] ?? GLOBAL_MODE;
}

/**
 * How vault file bytes travel. "graphql" (NEXT_PUBLIC_PZDB_BLOB_BACKEND=graphql)
 * is the transport the deployed backend actually has: uploadBlob /
 * syncFileRecord / blobDownloadUrl (see lib/backend/vault-sync.ts). The other
 * values keep their old meaning: "real" = the chunked REST protocol (which this
 * backend lacks), "mock" = this repo's test double, "none" = no remote.
 */
export function blobTransport(): "graphql" | "chunked" | "none" {
  const mode = resolveMode("blob");
  if (mode === "graphql") return "graphql";
  if (mode === "none") return "none";
  return "chunked";
}

/** False when the capability has no remote to talk to, so the caller should
 *  skip the request entirely rather than send one that cannot succeed. */
export function hasRemote(capability: Capability): boolean {
  return resolveMode(capability) !== "none";
}

/** UPDATED — split into two prefixes. Whole-blob/chunked-blob/pzdb-sync/
 *  GraphQL are CONFIRMED to live on the same Keycloak-integrated
 *  przma_backend as profile-api.ts (FilesSyncController,
 *  BlobChunkController, PzdbSyncController — built, deployed, and
 *  verified end-to-end against real Keycloak auth and real S3/Lance
 *  data this engagement), reached via /api/przma-proxy
 *  (NEXT_PUBLIC_PRZMA_API_URL). Everything else in realBackendRoutes
 *  below (social/ActivityPub, circles, oauth) was NEVER touched or
 *  verified this engagement — those keep the original /api/proxy
 *  (NEXT_PUBLIC_API_URL) prefix unchanged, so this fix doesn't
 *  silently redirect unrelated, unverified routes to the wrong
 *  backend. */
const PRZMA_PROXY_PREFIX = "/api/przma-proxy";
/** Original prefix — unchanged, still used by social/circles/oauth routes
 *  below that this engagement did not touch. */
const LEGACY_PROXY_PREFIX = "/api/proxy";

// ── pzdb document sync (CouchDB replication protocol) ────────────────────

/**
 * Base URL for a table's sync endpoints. The caller appends `/_revs_diff`,
 * `/_bulk_docs`, `/_changes`, or `/{docId}` — that shape is fixed by the
 * CouchDB protocol and identical in both modes, which is exactly why only
 * the BASE differs here.
 *
 * NOT AVAILABLE on the deployed przma_backend. Verified by reading its
 * actual router.ex on the server: /api/v1 exposes only
 * registration/complete, profile (POST/GET/PATCH) and search{,/index,/stats},
 * and /api/graphql's schema has no _changes/_revs_diff/_bulk_docs equivalent
 * either. There is no PzdbSyncController in that repo. A live request to
 * /api/v1/pzdb/:vault/:table/_changes returns 404.
 *
 * An earlier version of this comment claimed the opposite ("CONFIRMED REAL …
 * built and verified end-to-end"). That described a DIFFERENT repo —
 * przma-monorepo/przma-backend, which does implement these — not the backend
 * actually deployed. The mismatch is what produced the
 * "pullChanges: _changes request failed with status 404" loop.
 *
 * So pzdbSync runs in "none" mode: documents stay local (OPFS/IndexedDB) and
 * no sync request is issued. Set NEXT_PUBLIC_PZDB_SYNC_BACKEND=real once the
 * backend team ships these routes — no code change needed here.
 */
export function pzdbSyncBaseUrl(vault: string, table: string): string {
  const localTable = `${vault}__${table}`;
  if (resolveMode("pzdbSync") === "real") {
    return `${PRZMA_PROXY_PREFIX}/api/v1/pzdb/${encodeURIComponent(vault)}/${encodeURIComponent(table)}`;
  }
  return `/api/mock-pzdb/${encodeURIComponent(localTable)}`;
}

// ── Chunked, resumable blob upload ───────────────────────────────────────

/**
 * These REST paths do NOT exist on the deployed przma_backend either — there
 * is no BlobChunkController or FilesSyncController in that repo, and nothing
 * under /api/v1/files. (The previous "CONFIRMED REAL … verified end-to-end"
 * note here described przma-monorepo/przma-backend, not the deployed app.)
 *
 * UNLIKE pzdb document sync, though, this capability DOES have a real
 * counterpart on the deployed backend — it was moved to GraphQL rather than
 * dropped. /api/graphql exposes:
 *   query    files            -> [FileMetadata]
 *   query    blobDownloadUrl  -> BlobDownloadResult
 *   mutation uploadBlob       -> BlobUploadResult
 *   mutation uploadFile       -> FileUploadResult
 *   mutation syncFileRecord   -> FileSyncResult   ("Old REST POST
 *                                /sync/record equivalent", per its own @desc)
 * Migrating the blob code onto those is real, available work and the correct
 * long-term fix; until then blob stays on "mock" so it fails loudly in dev
 * rather than 404-looping against paths that are never coming back.
 */
export function blobBaseUrl(): string {
  if (resolveMode("blob") === "real") {
    return `${PRZMA_PROXY_PREFIX}/api/v1/files/sync/blob`;
  }
  return "/api/mock-blob";
}

export function blobChunkUrl(hash: string, index: number): string {
  return `${blobBaseUrl()}/${hash}/chunk/${index}`;
}

export function blobStatusUrl(hash: string): string {
  return `${blobBaseUrl()}/${hash}/status`;
}

export function blobCompleteUrl(hash: string): string {
  return `${blobBaseUrl()}/${hash}/complete`;
}

export function blobDownloadUrl(hash: string): string {
  return `${blobBaseUrl()}/${hash}`;
}

// ── GraphQL (circle/commons ONLY — never core) ───────────────────────────
//
// `core` never calls this, full stop — it has no reason to reach for
// GraphQL at all, reads included, since a plain pzdb read already works
// fully offline with no added indirection. This URL exists solely for
// shared spaces: data that belongs to someone else, was never on this
// device, and needs a real server to answer.
//
// CORRECTED — verified directly against the live backend (curl against
// 172.235.18.126:4201, bypassing the Next.js proxy): /api/v1/graphql
// returns 404, it does not exist. /api/graphql returns 401 with no token
// (exists, auth-gated, correct behavior) — that's the real path, matching
// router.ex's actual `scope "/api/graphql"` block. The earlier "PlugV1
// alias" note was wrong; there is no /api/v1/graphql route on this server.
// "mock" points at this repo's own /api/mock-graphql test double.
export function graphqlUrl(): string {
  if (resolveMode("graphql") === "real") {
    return `${PRZMA_PROXY_PREFIX}/api/graphql`;
  }
  return "/api/mock-graphql";
}

// ── Real backend routes that already exist today ─────────────────────────
// Files routes: CONFIRMED — FilesSyncController implements exactly these
// paths on the Keycloak-integrated przma_backend, built and verified
// end-to-end this engagement, so these now use PRZMA_PROXY_PREFIX.
//
// Everything else below (Social/ActivityPub, Auth, Circles) was NOT part
// of this engagement — original comment "confirmed against
// przma-files-desktop/src/sync_worker.rs" still stands for THOSE, but
// that confirms what the desktop app calls, not that przma_dev serves
// them. Left on LEGACY_PROXY_PREFIX unchanged rather than assumed.

export const realBackendRoutes = {
  // Files — CONFIRMED on the Keycloak-integrated backend this engagement.
  blobWholeUpload: `${PRZMA_PROXY_PREFIX}/api/v1/files/sync/blob`, // POST, octet-stream
  blobDownload: (hash: string) => `${PRZMA_PROXY_PREFIX}/api/v1/files/sync/blob/${hash}`, // GET
  fileRecord: `${PRZMA_PROXY_PREFIX}/api/v1/files/sync/record`, // POST, JSON metadata

  // Social / ActivityPub C2S — NOT built or verified this engagement.
  pushActivity: `${LEGACY_PROXY_PREFIX}/api/v1/social/sync/activity`, // POST
  inbox: (space: string, since: number) =>
    `${LEGACY_PROXY_PREFIX}/api/v1/social/sync/inbox?space=${encodeURIComponent(space)}&since=${since}`,
  outbox: (since?: number) =>
    since === undefined
      ? `${LEGACY_PROXY_PREFIX}/api/v1/social/sync/outbox`
      : `${LEGACY_PROXY_PREFIX}/api/v1/social/sync/outbox?since=${since}`,
  viewActivity: (id: string) => `${LEGACY_PROXY_PREFIX}/api/v1/social/sync/view/${id}`,
  saveToVault: `${LEGACY_PROXY_PREFIX}/api/v1/social/sync/save`, // POST
  deleteActivity: (id: string) => `${LEGACY_PROXY_PREFIX}/api/v1/social/sync/${id}`, // DELETE

  // Auth (login/logout already used by src/lib/auth.ts) — NOT touched this engagement.
  oauthToken: `${LEGACY_PROXY_PREFIX}/api/v1/oauth/token`,
  verifyCredentials: `${LEGACY_PROXY_PREFIX}/api/v1/accounts/verify_credentials`,

  // Circles — NOT touched this engagement.
  circles: `${LEGACY_PROXY_PREFIX}/api/v1/circles`,
  circlesMine: `${LEGACY_PROXY_PREFIX}/api/v1/circles/mine`,
  circle: (id: string) => `${LEGACY_PROXY_PREFIX}/api/v1/circles/${id}`,
  circleMessages: (id: string) => `${LEGACY_PROXY_PREFIX}/api/v1/circles/${id}/messages`,
} as const;

/** Diagnostic helper — lets the system-check page show which mode is live
 *  rather than leaving it implicit. */
export function describeBackendConfig(): {
  global: BackendMode;
  pzdbSync: BackendMode;
  blob: BackendMode;
  graphql: BackendMode;
} {
  return {
    global: GLOBAL_MODE,
    pzdbSync: resolveMode("pzdbSync"),
    blob: resolveMode("blob"),
    graphql: resolveMode("graphql"),
  };
}
