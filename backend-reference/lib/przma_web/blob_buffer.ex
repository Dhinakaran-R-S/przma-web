defmodule PRZMAWeb.BlobBuffer do
  @moduledoc """
  Real S3 multipart streaming — replaces the earlier version of this module,
  which buffered an entire file in memory before one PutObject call (a real,
  documented gap: unbounded RAM per concurrent upload, and a server restart
  silently destroyed in-flight uploads). This version streams chunks OUT of
  memory as they arrive, via S3's real multipart upload API:

      CreateMultipartUpload  -> upload_id
      UploadPart (per part)  -> ETag, bytes leave memory immediately
      CompleteMultipartUpload -> S3 assembles the parts server-side

  THE REAL CONSTRAINT THIS DESIGN WORKS AROUND: S3 requires every part
  EXCEPT THE LAST to be at least 5 MB. The browser sends 4 MB chunks
  (cas.ts's CHUNK_SIZE) — mapping chunks 1:1 onto S3 parts would make the
  second-to-last UploadPart call fail outright. So this buffers just enough
  incoming chunks to cross the 5 MB line, flushes that as ONE real S3 part,
  and repeats — bounded to a few MB per upload, never the whole file. A
  single small file (one chunk, never reaching 5 MB) is handled correctly
  too: S3's "last part has no minimum" rule means a multipart upload with
  exactly one part, of any size, is valid.

  State per hash: an upload_id once initiated, a small pending-bytes buffer
  (cleared on every real flush, so it never grows past ~part-size), and the
  ordered list of completed {part_number, etag} pairs multipart completion
  needs. State still resets on server restart — that part of the original
  gap is unchanged, and a real production version would persist this small
  bookkeeping (not the bytes) somewhere durable. What's fixed here is the
  unbounded-memory part, not restart-durability.
  """
  use Agent
  require Logger

  @min_part_bytes 5 * 1024 * 1024

  def start_link(_opts), do: Agent.start_link(fn -> %{} end, name: __MODULE__)

  def bucket, do: Application.get_env(:przma, :blob_bucket)
  # Public — BlobSyncController.download needs the exact same key a prior
  # upload used, and duplicating the format string there would silently
  # drift from this one the next time either changes.
  def key_for(hash, did), do: "#{Application.get_env(:przma, :blob_prefix)}/#{sanitize(did)}/cas/#{hash}"
  defp sanitize(s), do: String.replace(s, [":", " "], "_")

  @doc """
  Accepts one chunk. Initiates the S3 multipart upload on the first chunk
  for this hash. Buffers bytes only until they cross @min_part_bytes, then
  immediately uploads that batch as a real S3 part and drops it from
  memory — the buffer never holds more than one part's worth of data.
  """
  def put_chunk(hash, did, index, data) do
    Agent.get_and_update(__MODULE__, fn state ->
      upload = Map.get(state, hash) || init_upload(hash, did)

      pending = upload.pending <> data
      received = MapSet.put(upload.received, index)
      upload = %{upload | pending: pending, received: received}

      upload =
        if byte_size(pending) >= @min_part_bytes do
          flush_part(hash, upload)
        else
          upload
        end

      {upload.received, Map.put(state, hash, upload)}
    end)
  end

  def received_indices(hash) do
    Agent.get(__MODULE__, fn state ->
      case Map.get(state, hash) do
        nil -> []
        upload -> upload.received |> MapSet.to_list() |> Enum.sort()
      end
    end)
  end

  @doc """
  Flushes whatever's left in the buffer as the FINAL part (valid at any
  size, including under 5 MB — the "last part" exception), then completes
  the multipart upload. Returns {:ok, size_bytes} or {:error, reason}.
  """
  def complete(hash) do
    Agent.get_and_update(__MODULE__, fn state ->
      case Map.get(state, hash) do
        nil ->
          {{:error, :no_chunks}, state}

        upload ->
          upload =
            if byte_size(upload.pending) > 0 do
              flush_part(hash, upload)
            else
              upload
            end

          if upload.parts == [] do
            {{:error, :no_chunks}, state}
          else
            result =
              ExAws.S3.complete_multipart_upload(
                bucket(),
                upload.key,
                upload.upload_id,
                Enum.reverse(upload.parts)
              )
              |> ExAws.request()

            case result do
              {:ok, _} ->
                Logger.info("[BlobBuffer] completed multipart upload, #{length(upload.parts)} parts, key=#{upload.key}")
                {{:ok, upload.total_bytes}, Map.delete(state, hash)}

              {:error, reason} ->
                {{:error, reason}, state}
            end
          end
      end
    end)
  end

  def clear(hash), do: Agent.update(__MODULE__, &Map.delete(&1, hash))

  # ── private ──────────────────────────────────────────────────────────────

  defp init_upload(hash, did) do
    key = key_for(hash, did)

    {:ok, %{body: %{upload_id: upload_id}}} =
      ExAws.S3.initiate_multipart_upload(bucket(), key) |> ExAws.request()

    Logger.info("[BlobBuffer] initiated multipart upload key=#{key} upload_id=#{upload_id}")

    %{
      key: key,
      upload_id: upload_id,
      pending: <<>>,
      part_number: 1,
      parts: [],
      received: MapSet.new(),
      total_bytes: 0
    }
  end

  # The actual "stream it out of memory" step — one real UploadPart call,
  # then the buffer that held those bytes is gone.
  defp flush_part(hash, upload) do
    {:ok, %{headers: headers}} =
      ExAws.S3.upload_part(bucket(), upload.key, upload.upload_id, upload.part_number, upload.pending)
      |> ExAws.request()

    etag = find_header(headers, "etag")
    part_size = byte_size(upload.pending)

    Logger.info(
      "[BlobBuffer] flushed part #{upload.part_number} (#{part_size} bytes) for hash=#{hash}, memory released"
    )

    %{
      upload
      | pending: <<>>,
        part_number: upload.part_number + 1,
        parts: [{upload.part_number, etag} | upload.parts],
        total_bytes: upload.total_bytes + part_size
    }
  end

  # S3-compatible servers vary in header casing; ExAws doesn't normalize it.
  defp find_header(headers, name) do
    headers
    |> Enum.find(fn {k, _v} -> String.downcase(k) == name end)
    |> elem(1)
  end
end
