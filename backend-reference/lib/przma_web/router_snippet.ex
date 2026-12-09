# NOT a real module — copy this scope block into your actual
# przma-phoenix/lib/przma_web/router.ex, inside the existing PRZMAWeb.Router
# module, next to the FILE SYNC scope that's already there (same pipeline).

# ── NOTES SYNC (direct upsert/query, matches PzdbNotesController) ─────────

scope "/api/v1/pzdb/notes", PRZMAWeb do
  pipe_through [:api, :require_did_auth]

  post "/:id",      PzdbNotesController, :upsert_note
  get  "/",          PzdbNotesController, :list_notes
  post "/:id/body", PzdbNotesController, :upsert_body
  get  "/:id/body",  PzdbNotesController, :get_body
end

# ── PZDB SYNC (CouchDB-replication-protocol, matches PzdbSyncController) ──
# This is what przma-web's real pzdb-sync-client.ts actually calls for
# EVERY table SyncStatusBar syncs (files/notes/notes_body/activity metadata)
# — the primary integration point, separate from PzdbNotesController above.
# Route order matters: literal segments before the ":docid" catch-all.

scope "/api/v1/pzdb/:vault/:table", PRZMAWeb do
  pipe_through [:api, :require_did_auth]

  post "/_revs_diff", PzdbSyncController, :revs_diff
  post "/_bulk_docs", PzdbSyncController, :bulk_docs
  get  "/_changes",   PzdbSyncController, :changes
  get  "/:docid",     PzdbSyncController, :show_doc
end

# ── BLOB SYNC (chunked upload + download, matches BlobSyncController) ─────
# The existing scope already had chunk/status/complete (upload only) — ADD
# the "/:hash" GET route below to the SAME scope. This is the actual fix
# for the missing multi-device blob gap: without it, a FileRecord that
# synced (metadata-only) to a second device has no way to ever fetch its
# blob — confirmed live, see BlobSyncController's moduledoc.

scope "/api/v1/files/sync/blob", PRZMAWeb do
  pipe_through [:api]

  post "/:hash/chunk/:index", BlobSyncController, :chunk
  get  "/:hash/status",       BlobSyncController, :status
  post "/:hash/complete",     BlobSyncController, :complete
  get  "/:hash",               BlobSyncController, :download
end
