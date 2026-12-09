# Intended real location: przma-phoenix/lib/przma_web/controllers/pzdb_sync_controller.ex
#
# Implements the 4 CouchDB-replication-protocol endpoints przma-web's real,
# already-tested TypeScript client (src/lib/pzdb/pzdb-sync-client.ts) sends —
# verified field-for-field against that file and schema.ts, not guessed:
#   POST /api/v1/pzdb/:vault/:table/_revs_diff
#   POST /api/v1/pzdb/:vault/:table/_bulk_docs
#   GET  /api/v1/pzdb/:vault/:table/_changes
#   GET  /api/v1/pzdb/:vault/:table/:docid
#
# This is the SAME protocol the very first draft of this work (the one you
# originally pasted) attempted, rebuilt for real against your actual server:
# real LanceDB calls (verified via a real `cargo build` in an isolated
# sandbox on your own server, not guessed), and a Lance-native seq counter
# instead of Postgres (matching the "no Postgres, decentralized" correction
# from earlier in this work) — see native/przma_pzdb_nif/src/lib.rs's
# pzdb_reserve_seq/pzdb_revs_diff/pzdb_bulk_insert/pzdb_changes_since/
# pzdb_get_doc, added alongside (not replacing) the 8 original functions.
#
# STORAGE: every synced table lives at "{table}_sync" in Lance (see
# sync_table_name in lib.rs), physically separate from the domain-specific
# tables (files.lance, notes.lance, ...) `PzDb.write`/`PRZMAWeb.
# PzdbNotesController` already use — so this can coexist with that work
# without either one corrupting the other's schema.
#
# ⚠️ Router wiring (add to router.ex, same :api/:require_did_auth pipeline
# already used elsewhere — route order matters: literal segments
# (_revs_diff/_bulk_docs/_changes) must come before the ":docid" catch-all):
#
#   scope "/api/v1/pzdb/:vault/:table", PRZMAWeb do
#     pipe_through [:api, :require_did_auth]
#
#     post "/_revs_diff", PzdbSyncController, :revs_diff
#     post "/_bulk_docs",  PzdbSyncController, :bulk_docs
#     get  "/_changes",    PzdbSyncController, :changes
#     get  "/:docid",      PzdbSyncController, :show_doc
#   end

defmodule PRZMAWeb.PzdbSyncController do
  use PRZMAWeb, :controller

  alias PRZMA.PzDb.NIF
  require Logger

  # POST .../_revs_diff
  # Request body: { "<docid>": ["<rev>", ...], ... }
  # Response:     { "<docid>": { "missing": ["<rev>", ...] }, ... }
  def revs_diff(conn, %{"vault" => vault, "table" => table} = params) do
    requested = Map.drop(params, ["vault", "table"])
    {base, table_path} = db_uri_for(vault, table)

    case NIF.pzdb_revs_diff(base, table_path, Jason.encode!(requested)) |> extract_json() do
      {:ok, json} ->
        conn |> put_resp_content_type("application/json") |> send_resp(200, json)

      {:error, reason} ->
        Logger.error("[PzdbSyncController] revs_diff failed vault=#{vault} table=#{table} reason=#{inspect(reason)}")
        conn |> put_status(500) |> json(%{error: inspect(reason)})
    end
  end

  # POST .../_bulk_docs
  # Request body: { "docs": [ { "_id", "_rev", "_revisions", "_deleted"?, ...body }, ... ], "new_edits": false }
  def bulk_docs(conn, %{"vault" => vault, "table" => table} = params) do
    docs = Map.get(params, "docs", [])
    new_edits = Map.get(params, "new_edits", true)

    if new_edits do
      conn |> put_status(400) |> json(%{error: "this endpoint only supports new_edits: false"})
    else
      {base, table_path} = db_uri_for(vault, table)

      with {:ok, %{"first_seq" => first_seq}} <-
             NIF.pzdb_reserve_seq(base, table_path, length(docs)) |> decode_nif_result(),
           rows = docs |> Enum.with_index() |> Enum.map(fn {doc, idx} -> to_pzdb_row(doc, first_seq + idx) end),
           {:ok, _} <- NIF.pzdb_bulk_insert(base, table_path, Jason.encode!(rows)) |> decode_nif_result() do
        json(conn, %{ok: true, count: length(docs)})
      else
        {:error, reason} ->
          Logger.error("[PzdbSyncController] bulk_docs failed vault=#{vault} table=#{table} reason=#{inspect(reason)}")
          conn |> put_status(500) |> json(%{error: inspect(reason)})
      end
    end
  end

  # GET .../_changes?since=<seq>
  def changes(conn, %{"vault" => vault, "table" => table} = params) do
    since = params |> Map.get("since", "0") |> String.to_integer()
    {base, table_path} = db_uri_for(vault, table)

    case NIF.pzdb_changes_since(base, table_path, since) |> extract_json() do
      {:ok, json} ->
        conn |> put_resp_content_type("application/json") |> send_resp(200, json)

      {:error, reason} ->
        Logger.error("[PzdbSyncController] changes failed vault=#{vault} table=#{table} reason=#{inspect(reason)}")
        conn |> put_status(500) |> json(%{error: inspect(reason)})
    end
  end

  # GET .../:docid?revs=true&rev=<rev>&conflicts=true
  #
  # ADDED: real conflict exposure, same convention CouchDB itself uses —
  # ?conflicts=true adds a "_conflicts" array of the OTHER leaf revision
  # ids that lost the "which one is current" pick but were never actually
  # discarded (see PZDB_SYNC_NOTES.md / the live CRDT test: the storage
  # layer already kept every conflicting revision, nothing fetched them
  # until now). "Leaf" here means: shares the document's highest
  # rev_generation — our simple, honest definition, not a full DAG-leaf
  # walk. Good enough because this system doesn't yet build a revision ON
  # TOP of a merge (see pullChangesResolvingConflicts on the client side),
  # so every un-merged conflict really does sit at the same generation.
  def show_doc(conn, %{"vault" => vault, "table" => table, "docid" => docid} = params) do
    rev = Map.get(params, "rev")
    want_conflicts = Map.get(params, "conflicts") == "true"
    {base, table_path} = db_uri_for(vault, table)

    with {:ok, %{"revisions" => revisions}} <- NIF.pzdb_get_doc(base, table_path, docid) |> decode_nif_result(),
         target when not is_nil(target) <- pick_revision(revisions, rev) do
      body_fields = Jason.decode!(target["body"] || "{}")
      body_fields = if target["context_ref"], do: Map.put(body_fields, "@context", target["context_ref"]), else: body_fields
      body_fields = if target["doc_type"], do: Map.put(body_fields, "type", target["doc_type"]), else: body_fields

      response =
        Map.merge(body_fields, %{
          "_id" => docid,
          "_rev" => target["rev"],
          "_deleted" => target["is_deleted"],
          "_revisions" => %{
            "start" => target["rev_generation"],
            "ids" => ancestry_hashes(revisions, target)
          }
        })

      response =
        if want_conflicts do
          Map.put(response, "_conflicts", leaf_conflicts(revisions, target))
        else
          response
        end

      json(conn, response)
    else
      nil -> conn |> put_status(404) |> json(%{error: "not_found"})
      {:error, reason} ->
        Logger.error("[PzdbSyncController] show_doc failed vault=#{vault} table=#{table} docid=#{docid} reason=#{inspect(reason)}")
        conn |> put_status(500) |> json(%{error: inspect(reason)})
    end
  end

  # ── private ──────────────────────────────────────────────────────────────

  # Deliberately NOT PzDb.resolve/1 — that's the 4-segment domain-table
  # path (did/service/space/table). Sync-protocol tables use a simpler,
  # separate layout: {global_base}/{sanitized_vault}/pzdb_sync/{table}
  # (the Rust side then suffixes the actual Lance table name with "_sync",
  # see sync_table_name in lib.rs) — same global_base config as everything
  # else, no separate credentials or storage location.
  defp db_uri_for(vault, table) do
    global_base = Application.get_env(:przma, :vault_base_path, "/var/przma/vaults")
    sanitized_vault = String.replace(vault, [":", " "], "_")
    base = Enum.join([global_base, sanitized_vault, "pzdb_sync"], "/")
    {base, table}
  end

  # Rustler NIFs here return either a bare JSON string on success or a
  # tagged {:error, reason} tuple on failure — NOT {:ok, json} — matching
  # every other function in this crate (see PRZMA.PzDb's own to_result/1
  # comment: "Different NIF builds return either a tagged tuple ... or a
  # bare JSON string on success — accept both"). Real bug caught here via
  # the sandbox curl test: an earlier version of this file assumed
  # {:ok, json} always, which raised a CaseClauseError on every real call.
  defp extract_json(json) when is_binary(json), do: {:ok, json}
  defp extract_json({:error, reason}), do: {:error, reason}
  defp extract_json(other), do: {:error, "unexpected NIF return: #{inspect(other)}"}

  defp decode_nif_result(json) when is_binary(json), do: Jason.decode(json)
  defp decode_nif_result({:error, reason}), do: {:error, reason}
  defp decode_nif_result(other), do: {:error, "unexpected NIF return: #{inspect(other)}"}

  defp to_pzdb_row(doc, seq) do
    doc_id = Map.fetch!(doc, "_id")
    rev = Map.fetch!(doc, "_rev")
    deleted = Map.get(doc, "_deleted", false)
    revisions = Map.get(doc, "_revisions", %{})
    start = Map.get(revisions, "start", 1)
    ids = Map.get(revisions, "ids", [])

    parent_rev =
      case ids do
        [_self, parent_hash | _] -> "#{start - 1}-#{parent_hash}"
        _ -> nil
      end

    {doc_type, body_fields} = Map.pop(doc, "type")
    {context_ref, body_fields} = Map.pop(body_fields, "@context")
    body_fields = Map.drop(body_fields, ["_id", "_rev", "_deleted", "_revisions"])

    %{
      "id" => "#{doc_id}::#{rev}",
      "doc_id" => doc_id,
      "rev" => rev,
      "rev_generation" => start,
      "parent_rev" => parent_rev,
      "is_deleted" => deleted,
      "seq" => seq,
      "doc_type" => doc_type,
      "context_ref" => context_ref,
      "body" => Jason.encode!(body_fields)
    }
  end

  # Every other revision at the SAME generation as the winner, excluding
  # the winner itself — the real, un-discarded losers of the "which one is
  # current" pick. Empty list means no conflict.
  defp leaf_conflicts(revisions, target) do
    revisions
    |> Enum.filter(fn r ->
      r["rev_generation"] == target["rev_generation"] and r["rev"] != target["rev"]
    end)
    |> Enum.map(& &1["rev"])
  end

  defp pick_revision([], _rev), do: nil

  defp pick_revision(revisions, nil),
    do: Enum.max_by(revisions, & &1["rev_generation"])

  defp pick_revision(revisions, rev),
    do: Enum.find(revisions, &(&1["rev"] == rev))

  # Walks the parent_rev chain across the doc's already-fetched revisions —
  # one Lance query total, not one round trip per ancestor.
  defp ancestry_hashes(all_revisions, target) do
    by_rev = Map.new(all_revisions, &{&1["rev"], &1})
    walk_ancestry(by_rev, target, [])
  end

  defp walk_ancestry(_by_rev, nil, acc), do: Enum.reverse(acc)

  defp walk_ancestry(by_rev, row, acc) do
    hash = row["rev"] |> String.split("-", parts: 2) |> List.last()
    acc = [hash | acc]

    case row["parent_rev"] && Map.get(by_rev, row["parent_rev"]) do
      nil -> Enum.reverse(acc)
      parent_row -> walk_ancestry(by_rev, parent_row, acc)
    end
  end
end
