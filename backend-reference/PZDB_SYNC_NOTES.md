# pzdb sync — backend reference notes

This is a small, deliberately minimal addition — not a from-scratch backend.
Your real backend already has a working `PRZMA.PzDb` facade and a NIF crate
(`przma_pzdb_nif`) that already compiles and handles files/activity/circles/
contacts/profile. This folder adds exactly the one real gap found: **Notes
has no schema and no endpoint**, so it currently can't sync at all.

Nothing here was copied wholesale from your server — earlier passes of this
work pulled in more (CAS, ServicesCatalogue, a full CouchDB-protocol
controller) than the actual goal needed; that's been removed. What's left is
the minimum to make Notes work, verified as far as it honestly can be
without applying it to your live server.

## What's here

| File | What it is |
|---|---|
| `native/przma_pzdb_nif/src/lib.rs` | Your real, proven NIF crate (pulled from the server), **plus** `notes_schema()`/`notes_body_schema()` and their `schema_for`/`pzdb_upsert` match arms — the only actual addition |
| `native/przma_pzdb_nif/Cargo.toml` / `Cargo.lock` | Unchanged, pulled from your server — the proven, working dependency pins (`lancedb = "0.9"`, `arrow-* = "=52.2.0"`) |
| `lib/przma/pzdb/nif.ex` | Unchanged, pulled from your server — real, already wired to the real crate |
| `lib/przma/pzdb/pzdb.ex` | Unchanged, pulled from your server — real `write`/`query`/`ensure_table` facade |
| `lib/przma_web/controllers/pzdb_notes_controller.ex` | **New** — direct upsert/query for `notes`/`notes_body`, matching how `FileSyncController` already talks to `PzDb` for files (no revision history — see below) |
| `router_snippet.ex` | The scope block to paste into your real `router.ex` |

## Why no revision/seq/`_changes` sync protocol

Checked directly against your real code: `PzDb.write` is a plain upsert-by-id
(delete-then-add in the NIF), and `query_since/2` in your Lance/Linode vault
adapter is `{:error, :not_implemented}` — there's no revision history or
incremental changes feed anywhere in the real backend today. przma-web's
`pzdb-sync-client.ts` was originally built assuming CouchDB-style
`_revs_diff`/`_bulk_docs`/`_changes` semantics that don't exist here. Rather
than build that from scratch, `PzdbNotesController` matches what's real:
direct per-record upsert and filtered read, same as files already work.

## Verified so far

- **The updated crate (with the Notes schema addition) compiles for real** —
  built successfully in an isolated sandbox on your actual server
  (`/app/backend_reference_sandbox/`, a throwaway folder, not your real
  project), same container, same toolchain, same cached dependencies as your
  live server would use. This is not a guess.
- Field names/shapes in `pzdb_notes_controller.ex` match what
  `NotesContainer.tsx`/`PzdbCollabEditor.tsx` actually send (checked
  directly), not assumed.

## Not yet done

- **Not applied to your live server.** The process actually answering your
  configured backend URL is running an older, never-compiled copy of this
  crate. Applying this (copying the crate + controller + router snippet in,
  building, restarting) is a real, live-impacting step — hasn't happened,
  waiting on you to say go.
- **Activity** still needs its own mapping work — the real `activity_schema`
  (`owner_did`, `activity_type`, `to_json`, `raw_json`, `user_type`, ...)
  doesn't match przma-web's AS2/JSON-LD shape at all. Not attempted here;
  scope it separately when ready.
- **Files** needs nothing further — already fully real and working via the
  existing `FileSyncController`.
- **No real authorization layered on top of `PzdbNotesController`** — it
  only trusts `conn.assigns[:did]` from whatever auth pipeline you wire it
  behind, same trust level `FileSyncController` already operates at.

## Once applied

No przma-web path changes needed for Notes beyond wiring `NotesContainer`'s
save calls to hit `POST /api/v1/pzdb/notes/:id` and
`POST /api/v1/pzdb/notes/:id/body` instead of local-only pzdb writes — that
client-side change hasn't been made yet either, since there was no working
backend endpoint to point it at until now.
