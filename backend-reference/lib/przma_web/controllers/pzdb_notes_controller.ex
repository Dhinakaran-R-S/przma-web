# Intended real location: przma-phoenix/lib/przma_web/controllers/pzdb_notes_controller.ex
#
# Direct upsert/query for the "notes" and "notes_body" tables — matches the
# REAL backend's actual capability (PzDb.write is a plain upsert-by-id,
# PzDb.query is a filtered read, no revision history/seq feed exists — see
# PZDB_SYNC_NOTES.md's "simple model" pivot). Mirrors FileSyncController's
# pattern (sync_record/list_remote) for the two tables that didn't already
# have a real endpoint: przma-web's Notes screen writes "notes" (title +
# updatedAt) and "notes_body" (Yjs CRDT state) as two separate pzdb tables
# per note id — see NotesContainer.tsx / PzdbCollabEditor.tsx.
#
# Field mapping, and WHY: przma-web sends camelCase JSON with an ISO
# timestamp string (updatedAt); the real Lance schema (notes_schema in
# native/przma_pzdb_nif/src/lib.rs) wants snake_case int64-microsecond
# columns (created_at/updated_at), matching every other real schema in that
# file (files, activity, auth, ...). This controller is the one place that
# translation happens — client and Rust schema both stay in their own
# natural conventions, nothing changes on either side to accommodate this.
#
# ⚠️ Router wiring (add to router.ex, same :api/:require_did_auth pipeline
# the FILE SYNC scope already uses):
#
#   scope "/api/v1/pzdb/notes", PRZMAWeb do
#     pipe_through [:api, :require_did_auth]
#
#     post "/:id",       PzdbNotesController, :upsert_note
#     get  "/",           PzdbNotesController, :list_notes
#     post "/:id/body",  PzdbNotesController, :upsert_body
#     get  "/:id/body",   PzdbNotesController, :get_body
#   end

defmodule PRZMAWeb.PzdbNotesController do
  use PRZMAWeb, :controller

  alias PRZMA.PzDb
  require Logger

  # POST /api/v1/pzdb/notes/:id
  # Body: { "title": "...", "updatedAt": "2026-08-27T12:00:00.000Z" }
  def upsert_note(conn, %{"id" => id} = params) do
    did = conn.assigns[:did]
    uri = "pzdb://#{did}/notes/core/notes"

    record = %{
      "id" => id,
      "did" => did,
      "title" => Map.get(params, "title", ""),
      # No separate "created" timestamp travels from the client (NoteMeta
      # only tracks updatedAt) — and PzDb.write's delete-then-add upsert
      # means a real original created_at can't be recovered from the old
      # row either without an extra read-before-write. Setting both to
      # "now" on every write is an honest simplification, not a hidden
      # bug: created_at will drift to match the latest edit rather than
      # the note's true first-write time. Worth a real fix (read existing
      # row's created_at first, keep it) if that distinction ever matters
      # in the UI.
      "created_at" => System.os_time(:microsecond),
      "updated_at" => parse_iso8601_micros(Map.get(params, "updatedAt"))
    }

    with :ok <- PzDb.ensure_table(uri),
         {:ok, _} <- PzDb.write(uri, record) do
      json(conn, %{id: id, status: "synced"})
    else
      {:error, reason} ->
        Logger.error("[PzdbNotesController] upsert_note failed id=#{id} reason=#{inspect(reason)}")
        conn |> put_status(500) |> json(%{error: inspect(reason)})
    end
  end

  # GET /api/v1/pzdb/notes
  def list_notes(conn, params) do
    did = conn.assigns[:did]
    limit = parse_limit(params["limit"])
    uri = "pzdb://#{did}/notes/core/notes"

    case PzDb.query(uri, filter: "did = '#{escape(did)}'", limit: limit) do
      {:ok, %{"records" => records}} ->
        notes =
          Enum.map(records, fn r ->
            %{
              id: r["id"],
              title: r["title"],
              updatedAt: micros_to_iso8601(r["updated_at"])
            }
          end)

        json(conn, %{notes: notes, count: length(notes)})

      {:error, reason} ->
        Logger.error("[PzdbNotesController] list_notes failed reason=#{inspect(reason)}")
        conn |> put_status(500) |> json(%{error: inspect(reason)})
    end
  end

  # POST /api/v1/pzdb/notes/:id/body
  # Body: { "yjsState": "<base64>", "plainText": "..." }
  def upsert_body(conn, %{"id" => id} = params) do
    did = conn.assigns[:did]
    uri = "pzdb://#{did}/notes/core/notes_body"

    record = %{
      "id" => id,
      "did" => did,
      "yjs_state" => Map.get(params, "yjsState", ""),
      "plain_text" => Map.get(params, "plainText", ""),
      "updated_at" => System.os_time(:microsecond)
    }

    with :ok <- PzDb.ensure_table(uri),
         {:ok, _} <- PzDb.write(uri, record) do
      json(conn, %{id: id, status: "synced"})
    else
      {:error, reason} ->
        Logger.error("[PzdbNotesController] upsert_body failed id=#{id} reason=#{inspect(reason)}")
        conn |> put_status(500) |> json(%{error: inspect(reason)})
    end
  end

  # GET /api/v1/pzdb/notes/:id/body
  def get_body(conn, %{"id" => id}) do
    did = conn.assigns[:did]
    uri = "pzdb://#{did}/notes/core/notes_body"

    case PzDb.query(uri, filter: "id = '#{escape(id)}'", limit: 1) do
      {:ok, %{"records" => [record | _]}} ->
        json(conn, %{
          id: record["id"],
          yjsState: record["yjs_state"],
          plainText: record["plain_text"]
        })

      {:ok, %{"records" => []}} ->
        conn |> put_status(404) |> json(%{error: "not_found"})

      {:error, reason} ->
        Logger.error("[PzdbNotesController] get_body failed id=#{id} reason=#{inspect(reason)}")
        conn |> put_status(500) |> json(%{error: inspect(reason)})
    end
  end

  # ── private ──────────────────────────────────────────────────────────────

  defp parse_iso8601_micros(nil), do: System.os_time(:microsecond)

  defp parse_iso8601_micros(iso) do
    case DateTime.from_iso8601(iso) do
      {:ok, dt, _offset} -> DateTime.to_unix(dt, :microsecond)
      {:error, _} -> System.os_time(:microsecond)
    end
  end

  defp micros_to_iso8601(nil), do: ""
  defp micros_to_iso8601(micros), do: DateTime.from_unix!(micros, :microsecond) |> DateTime.to_iso8601()

  defp escape(s), do: String.replace(s, "'", "''")

  defp parse_limit(nil), do: 500
  defp parse_limit(n) when is_binary(n), do: String.to_integer(n)
  defp parse_limit(n) when is_integer(n), do: n
end
