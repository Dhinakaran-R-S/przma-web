defmodule PRZMAWeb.BlobSyncController do
  @moduledoc """
  Real chunked blob upload against S3 — matches the exact protocol
  przma-web's blob-sync.ts calls in real mode (endpoints.ts's blobChunkUrl/
  blobStatusUrl/blobCompleteUrl): POST .../chunk/:index, GET .../status,
  POST .../complete. Response shapes mirror the original mock-blob route
  (src/app/api/mock-blob/[hash]/[...rest]/route.ts) exactly, since that's
  what the client was built and tested against.

  UPDATED: chunks now stream into a real S3 multipart upload as they
  arrive (see BlobBuffer's own moduledoc) instead of buffering the whole
  file in memory before one PutObject call. did is now needed on EVERY
  chunk, not just complete — S3's CreateMultipartUpload needs the final
  object key before the first byte can be sent, and the key is namespaced
  by did (see BlobBuffer.key_for).

  UPDATED AGAIN: added `download` — a real, previously-missing gap. Upload
  only ever moved bytes FROM a browser TO S3; nothing moved them back, so a
  FileRecord that synced (metadata-only, via PzdbSyncController) to a
  SECOND device had no way to ever fetch its actual blob. That device's
  local CAS registry would show zero entries for a hash it had never
  itself uploaded, and every read would 404 forever — confirmed live via a
  fresh browser profile pulling real synced FileRecords and finding no
  local CAS entry for any of them. `download` closes that: GET the same S3
  key `key_for/2` would have written, streamed straight back.

  UPDATED AGAIN: `download` now honors an incoming `Range` request header
  — the counterpart to uploadBlobChunked's parallel chunk upload, on the
  download side. przma-web's `downloadBlobChunked` (blob-sync.ts) sends up
  to 4 concurrent Range requests for a large blob instead of one big GET;
  without this, every one of those requests would silently get back the
  FULL body regardless of the Range header, and the client would (by
  design — see downloadBlobChunked's self-adapting first-request check)
  correctly detect that and fall back to one plain request. So this isn't
  a hard requirement for correctness, only for actually getting the
  parallel-download throughput win. Verified against the reference
  implementation in przma-web's own mock
  (src/app/api/mock-blob/[hash]/route.ts) — same header parsing, same
  bytes=start-end form, same 206 + Content-Range response shape — so the
  client's behavior against this action should be identical to its
  already-tested behavior against that mock.
  """
  use PRZMAWeb, :controller
  alias PRZMAWeb.BlobBuffer
  require Logger

  def chunk(conn, %{"hash" => hash, "index" => index_str} = params) do
    index = String.to_integer(index_str)
    did = params["did"] || get_header(conn, "x-przma-did") || "anonymous"
    {:ok, body, conn} = read_full_body(conn)

    received = BlobBuffer.put_chunk(hash, did, index, body)
    json(conn, %{ok: true, index: index, received: MapSet.size(received), totalChunks: nil})
  end

  def status(conn, %{"hash" => hash}) do
    received = BlobBuffer.received_indices(hash)
    json(conn, %{received: received, totalChunks: nil, completed: false})
  end

  def complete(conn, %{"hash" => hash}) do
    case BlobBuffer.complete(hash) do
      {:ok, size_bytes} ->
        Logger.info("[BlobSyncController] completed upload hash=#{hash} size=#{size_bytes}")
        json(conn, %{ok: true, hash: hash, sizeBytes: size_bytes})

      {:error, :no_chunks} ->
        conn |> put_status(409) |> json(%{error: "incomplete", missing: []})

      {:error, reason} ->
        Logger.error("[BlobSyncController] complete failed hash=#{hash} reason=#{inspect(reason)}")
        conn |> put_status(500) |> json(%{error: inspect(reason)})
    end
  end

  @doc """
  Streams a blob's bytes back by hash. `did` identifies the ORIGINAL
  uploader (FileRecord.did), not necessarily the requesting session — the
  S3 key was written under the uploader's did (BlobBuffer.key_for), so a
  lookup under any other did would just 404 even if the hash is right.
  """
  def download(conn, %{"hash" => hash} = params) do
    did = params["did"] || get_header(conn, "x-przma-did")

    if is_nil(did) do
      conn |> put_status(400) |> json(%{error: "missing did"})
    else
      key = BlobBuffer.key_for(hash, did)
      range_header = get_header(conn, "range")

      # ⚠️ `range:` as ExAws.S3.get_object/3's option name for passing a Range
      # request header through to S3 is what the library's own docs show —
      # I have not run this against your installed ExAws version, so verify
      # the option name compiles/behaves as expected before relying on it in
      # production (same "flag what's unverified" convention as the rest of
      # this file's mix.exs comments). The VALUE needs no reformatting either
      # way — the client sends "bytes=start-end", which is also exactly the
      # syntax S3's Range header expects.
      s3_opts = if range_header, do: [range: range_header], else: []

      case ExAws.S3.get_object(BlobBuffer.bucket(), key, s3_opts) |> ExAws.request() do
        {:ok, %{body: body, status_code: 206, headers: headers}} ->
          conn
          |> put_resp_content_type("application/octet-stream")
          |> put_resp_header("accept-ranges", "bytes")
          |> maybe_put_content_range(headers)
          |> send_resp(206, body)

        {:ok, %{body: body, status_code: 200}} ->
          # No Range header sent, OR S3 chose to ignore it — either way this
          # IS the whole object; downloadBlobChunked's self-adapting first
          # request treats a 200 here as "ranges aren't supported, use this
          # response as the complete file" rather than an error.
          conn
          |> put_resp_content_type("application/octet-stream")
          |> send_resp(200, body)

        {:error, {:http_error, 404, _}} ->
          conn |> put_status(404) |> json(%{error: "not_found"})

        {:error, {:http_error, 416, _}} ->
          conn |> put_status(416) |> json(%{error: "range_not_satisfiable"})

        {:error, reason} ->
          Logger.error("[BlobSyncController] download failed hash=#{hash} reason=#{inspect(reason)}")
          conn |> put_status(500) |> json(%{error: inspect(reason)})
      end
    end
  end

  defp maybe_put_content_range(conn, headers) do
    case find_header(headers, "content-range") do
      nil -> conn
      value -> put_resp_header(conn, "content-range", value)
    end
  end

  defp find_header(headers, name) do
    case Enum.find(headers, fn {k, _v} -> String.downcase(k) == name end) do
      {_, v} -> v
      nil -> nil
    end
  end

  defp get_header(conn, name) do
    case Plug.Conn.get_req_header(conn, name) do
      [value | _] -> value
      [] -> nil
    end
  end

  defp read_full_body(conn, acc \\ []) do
    case Plug.Conn.read_body(conn, length: 100_000_000, read_length: 1_000_000) do
      {:ok, chunk, conn} -> {:ok, IO.iodata_to_binary([acc, chunk]), conn}
      {:more, chunk, conn} -> read_full_body(conn, [acc, chunk])
    end
  end
end
