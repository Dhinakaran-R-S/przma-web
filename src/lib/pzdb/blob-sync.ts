/**
 * blob-sync.ts
 * ──────────────
 * Chunked, resumable blob upload from OPFS to the server.
 *
 * WHY CHUNKED AT ALL — the honest reasoning, since a plain single-request
 * upload is simpler and would also work:
 *   The one thing chunking genuinely buys is RESUMABILITY. A browser tab is
 *   far more likely to be closed mid-upload than a desktop app, and a large
 *   file failing at 90% shouldn't restart from zero. Everything else people
 *   reach for chunking for (bounded memory, streaming from disk) is already
 *   solved by passing a Blob to fetch() — the browser streams it natively.
 *   So chunking is used HERE and ONLY where resumability is worth its cost:
 *   see SINGLE_REQUEST_THRESHOLD below.
 *
 * WHY THE RESUME STATE LIVES IN PZDB:
 *   A resumable upload has to durably remember "chunks 0..47 landed, 48..99
 *   remain" across page reloads, browser restarts, and offline periods.
 *   PzdbRow-backed FileRecord already carries `chunkCount` and
 *   `chunksReceived` (see files-vault.ts) — fields that were defined for
 *   exactly this and never used. So progress IS an ordinary pzdb document
 *   and inherits pzdb's durability for free, with no second persistence
 *   mechanism invented for it.
 *
 * WHAT'S VERIFIED vs ASSUMED:
 *   Measured in a real browser: Blob.slice() is zero-copy (~1.5 ms to carve
 *   20 MB into 5 slices), OPFS chunked writes run ~168 ms/20 MB, and
 *   incremental BLAKE3 is byte-identical to one-shot hashing. The wire
 *   protocol below is currently exercised against the in-memory mock at
 *   /api/mock-blob/ — the real backend routes do not exist yet, so
 *   `baseUrl` is the single place to repoint when they do.
 */

import { CHUNK_SIZE, getBlob, putFromStream, openRangedWrite, registerExistingFile } from "./cas";
import { blobChunkUrl, blobCompleteUrl, blobDownloadUrl, blobStatusUrl } from "./endpoints";
import { mapWithConcurrency } from "./concurrency";

/** Below this size, chunking's bookkeeping costs more than resumability is
 *  worth — a single request is strictly simpler and just as correct. */
export const SINGLE_REQUEST_THRESHOLD = CHUNK_SIZE; // 4 MB — i.e. one chunk

/** How many chunks (upload) or files (files-vault.ts's sync loop) run at
 *  once. Not tuned against a real network — 4 is a conservative default
 *  that gets real overlap without opening enough connections to trip a
 *  browser's per-origin limit (6, historically) or overwhelm a small
 *  sandbox server. */
export const DEFAULT_PARALLELISM = 4;

export interface UploadStatus {
  received: number[];
  totalChunks: number | null;
  completed: boolean;
}

export interface UploadProgress {
  chunksSent: number;
  totalChunks: number;
  bytesSent: number;
  totalBytes: number;
}

export interface UploadOptions {
  /** Overrides the URL from endpoints.ts. Normally unset — mock vs. real is an
   *  environment variable, not a per-call decision. Present for tests that need
   *  to point at a specific server. */
  baseUrl?: string;
  token?: string;
  did?: string;
  onProgress?: (p: UploadProgress) => void;
  /** Test hook: throw from here to simulate a mid-upload failure. Receives the
   *  chunk index about to be sent. Real callers never pass this. */
  beforeChunk?: (index: number) => void | Promise<void>;
}

function authHeaders(opts: UploadOptions): Record<string, string> {
  const h: Record<string, string> = {};
  if (opts.token) h["Authorization"] = `Bearer ${opts.token}`;
  if (opts.did) h["x-przma-did"] = opts.did;
  return h;
}

/** Asks the server which chunks it already has — the basis of resuming. */
export async function getUploadStatus(
  hash: string,
  opts: UploadOptions = {}
): Promise<UploadStatus> {
  const url = opts.baseUrl ? `${opts.baseUrl}/${hash}/status` : blobStatusUrl(hash);
  const res = await fetch(url, { headers: authHeaders(opts) });
  if (!res.ok) throw new Error(`getUploadStatus: HTTP ${res.status}`);
  return (await res.json()) as UploadStatus;
}

/**
 * Uploads a CAS blob in chunks, skipping any the server already has.
 *
 * Safe to call again after a failure or a page reload: it re-reads the
 * server's status first and only sends what's genuinely missing. Calling it
 * on an already-complete upload is a cheap no-op.
 */
export async function uploadBlobChunked(
  casUriOrHash: string,
  opts: UploadOptions = {}
): Promise<{ hash: string; sizeBytes: number; chunksSent: number; chunksSkipped: number }> {
  const hash = casUriOrHash.replace(/^cas:/, "");

  // getBlob, not get — never pulls the whole blob into memory.
  const file = await getBlob(hash);
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));

  // Resume: find out what's already there before sending anything.
  const status = await getUploadStatus(hash, opts);
  const alreadyHave = new Set(status.received);

  // PARALLEL, not sequential: up to DEFAULT_PARALLELISM chunks in flight at
  // once via mapWithConcurrency, instead of awaiting one chunk before
  // starting the next. Real throughput win on any connection where
  // per-request latency is a meaningful fraction of transfer time — a
  // sequential loop leaves the pipe idle between each chunk's round trip.
  // Resumability (the actual reason this is chunked at all, per this
  // file's top comment) is unaffected: `alreadyHave` is still checked per
  // chunk, and a failure still leaves whatever DID land recorded server-side
  // via getUploadStatus, for the next call to resume from — concurrency
  // just changes how many chunks are in flight at once, not what "resume"
  // means.
  let chunksSent = 0;
  let chunksSkipped = 0;
  let bytesSent = 0;
  const chunkIndices = Array.from({ length: totalChunks }, (_, i) => i);

  await mapWithConcurrency(chunkIndices, DEFAULT_PARALLELISM, async (index) => {
    const start = index * CHUNK_SIZE;
    const end = Math.min(start + CHUNK_SIZE, file.size);

    if (alreadyHave.has(index)) {
      chunksSkipped++;
      bytesSent += end - start;
      opts.onProgress?.({ chunksSent, totalChunks, bytesSent, totalBytes: file.size });
      return;
    }

    await opts.beforeChunk?.(index);

    // Zero-copy view onto the OPFS file — the browser streams these bytes
    // straight from disk, they never pass through the JS heap.
    const slice = file.slice(start, end);

    const chunkUrl = opts.baseUrl
      ? `${opts.baseUrl}/${hash}/chunk/${index}`
      : blobChunkUrl(hash, index);

    const res = await fetch(chunkUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "x-total-chunks": String(totalChunks),
        ...authHeaders(opts),
      },
      body: slice,
    });

    if (!res.ok) {
      throw new Error(
        `uploadBlobChunked: chunk ${index}/${totalChunks} failed with HTTP ${res.status}`
      );
    }

    chunksSent++;
    bytesSent += end - start;
    // Running totals, not "index + 1" — chunks complete out of order under
    // concurrency, so completion order no longer matches chunk index.
    opts.onProgress?.({ chunksSent: chunksSent + chunksSkipped, totalChunks, bytesSent, totalBytes: file.size });
  });

  // Finalize: server reassembles in index order and verifies the full BLAKE3.
  const completeUrl = opts.baseUrl ? `${opts.baseUrl}/${hash}/complete` : blobCompleteUrl(hash);
  const completeRes = await fetch(completeUrl, {
    method: "POST",
    headers: authHeaders(opts),
  });

  if (!completeRes.ok) {
    const body = await completeRes.json().catch(() => ({}));
    throw new Error(
      `uploadBlobChunked: complete failed with HTTP ${completeRes.status} — ${JSON.stringify(body)}`
    );
  }

  const result = (await completeRes.json()) as { hash: string; sizeBytes: number };
  return { hash: result.hash, sizeBytes: result.sizeBytes, chunksSent, chunksSkipped };
}

/**
 * Fetches a blob back from the server by hash and writes it STRAIGHT INTO
 * LOCAL CAS as the response streams in — the previously missing
 * counterpart to uploadBlobChunked, and, as of this pass, genuinely
 * streamed rather than buffered.
 *
 * REPLACES an earlier version (named `downloadBlob`) that did
 * `new Uint8Array(await res.arrayBuffer())` — the entire response held in
 * one JS-heap buffer before a single byte reached disk, the exact thing
 * the UPLOAD side of this file was already careful to avoid. Renamed to
 * `downloadBlobToCas` because the contract genuinely changed: this no
 * longer returns bytes at all, it returns once the blob is durably on
 * disk and registered in CAS — see cas.ts's putFromStream for where the
 * actual streaming write and hash-integrity check happen.
 *
 * `did` MUST be the file's original owner (FileRecord.did), not
 * necessarily the calling session: the server's S3 key was written under
 * the uploader's did (BlobBuffer.key_for on the backend), so any other
 * did 404s even for the right hash.
 *
 * This is what makes a file usable on a device that only ever received its
 * FileRecord metadata via pzdb sync and never the blob itself — see
 * files-vault.ts's getFileBytes, which calls this on a local CAS miss.
 */
export async function downloadBlobToCas(
  hash: string,
  did: string,
  mimeType: string,
  opts: UploadOptions = {}
): Promise<{ casUri: string; sizeBytes: number }> {
  const url = opts.baseUrl ? `${opts.baseUrl}/${hash}` : blobDownloadUrl(hash);
  const res = await fetch(url, { headers: { ...authHeaders(opts), "x-przma-did": did } });
  if (res.status === 404) {
    throw new Error(`downloadBlobToCas: no blob for hash "${hash}" under did "${did}" (HTTP 404)`);
  }
  if (!res.ok || !res.body) {
    throw new Error(`downloadBlobToCas: HTTP ${res.status} fetching hash "${hash}"`);
  }
  const { casUri, sizeBytes } = await putFromStream(res.body, hash, mimeType, "blob-sync-download");
  return { casUri, sizeBytes };
}

/**
 * Downloads a blob using PARALLEL RANGE REQUESTS — the download-side
 * counterpart to uploadBlobChunked's parallel chunk upload, requiring the
 * server to honor an HTTP `Range` header (S3 does natively; the mock
 * route and the real backend's `download` action both need to pass it
 * through — see this repo's mock at api/mock-blob/[hash]/route.ts for a
 * reference implementation, and hand the same Range-handling to the real
 * Phoenix `BlobSyncController.download`).
 *
 * SELF-ADAPTING, not a hard requirement: the FIRST range request is sent
 * alone, and its status tells this function whether ranges are actually
 * supported —
 *   206 Partial Content -> server honored the Range header; proceed with
 *                           the REMAINING chunks in parallel
 *   200 OK               -> server ignored Range and returned the whole
 *                           body; that response IS the complete file, use
 *                           it directly, no further requests needed
 * A server that doesn't understand Range at all (any current backend,
 * until the diff below is applied) transparently falls into the 200
 * case — this function degrades to "one plain request," not an error.
 *
 * `sizeBytes` must be known up front (from the FileRecord already synced
 * via pzdb) — unlike uploadBlobChunked, there's no local Blob to read
 * `.size` off before the network is involved.
 */
export async function downloadBlobChunked(
  hash: string,
  did: string,
  sizeBytes: number,
  mimeType: string,
  opts: UploadOptions = {}
): Promise<{ casUri: string; sizeBytes: number; usedRangeRequests: boolean }> {
  const url = opts.baseUrl ? `${opts.baseUrl}/${hash}` : blobDownloadUrl(hash);

  // Below the threshold, one plain streamed GET is simpler and just as
  // fast — same reasoning as SINGLE_REQUEST_THRESHOLD on the upload side.
  if (sizeBytes <= SINGLE_REQUEST_THRESHOLD) {
    const result = await downloadBlobToCas(hash, did, mimeType, opts);
    return { ...result, usedRangeRequests: false };
  }

  const totalChunks = Math.max(1, Math.ceil(sizeBytes / CHUNK_SIZE));
  const writable = await openRangedWrite(hash);

  async function fetchRange(index: number): Promise<{ status: number; bytes: Uint8Array }> {
    const start = index * CHUNK_SIZE;
    const end = Math.min(start + CHUNK_SIZE, sizeBytes) - 1;
    const res = await fetch(url, {
      headers: { ...authHeaders(opts), "x-przma-did": did, Range: `bytes=${start}-${end}` },
    });
    if (res.status === 404) {
      throw new Error(`downloadBlobChunked: no blob for hash "${hash}" under did "${did}" (HTTP 404)`);
    }
    if (res.status !== 206 && res.status !== 200) {
      throw new Error(`downloadBlobChunked: chunk ${index} failed with HTTP ${res.status}`);
    }
    return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
  }

  let rangesHonored = false;
  try {
    // Chunk 0 goes first, alone — its status is what tells us whether
    // ranges are actually supported before committing to N parallel ones.
    const first = await fetchRange(0);
    await writable.write({ type: "write", position: 0, data: first.bytes as BufferSource });

    if (first.status === 206) {
      rangesHonored = true;
      const remaining = Array.from({ length: totalChunks - 1 }, (_, i) => i + 1);
      await mapWithConcurrency(remaining, DEFAULT_PARALLELISM, async (index) => {
        const { bytes } = await fetchRange(index);
        await writable.write({ type: "write", position: index * CHUNK_SIZE, data: bytes as BufferSource });
      });
    }
    // else: status was 200 — the server ignored Range and that first
    // response already IS the whole file; nothing more to fetch.
  } finally {
    await writable.close();
  }

  const registered = await registerExistingFile(hash, mimeType, "blob-sync-download-chunked");
  return { ...registered, usedRangeRequests: rangesHonored };
}

/**
 * Uploads a blob, automatically choosing chunked vs single-request based on
 * size. This is the function callers should normally use — it keeps the
 * threshold decision in one place rather than at every call site.
 *
 * NOTE: the single-request path still targets the chunked endpoints (as chunk
 * 0 of 1) so the server only needs one protocol. If the real backend keeps its
 * existing whole-blob route, point this branch at that instead.
 */
export async function uploadBlob(
  casUriOrHash: string,
  opts: UploadOptions = {}
): Promise<{ hash: string; sizeBytes: number; chunked: boolean }> {
  const hash = casUriOrHash.replace(/^cas:/, "");
  const file = await getBlob(hash);
  const result = await uploadBlobChunked(hash, opts);
  return {
    hash: result.hash,
    sizeBytes: result.sizeBytes,
    chunked: file.size > SINGLE_REQUEST_THRESHOLD,
  };
}
