/**
 * cas.ts
 * ───────
 * Browser-side mirror of `przma-platform/src/cas.rs`'s `PlatformCas` — a single
 * BLAKE3-keyed content-addressed store, shared across every service, so file
 * blobs, attachments, and other binary content are never duplicated on disk.
 *
 * DELIBERATE DIFFERENCES FROM THE RUST VERSION (each one is a real design
 * choice made for the browser environment, not a missed detail):
 *
 *   - NO ON-DISK SHARDING BY HASH PREFIX. The Rust version shards blobs into
 *     `{shard_2}/{hash}` subdirectories because a real OS filesystem directory
 *     gets slow with tens of thousands of entries. OPFS doesn't have that same
 *     characteristic at the scale a single browser vault will ever reach, and
 *     every other OPFS file in this codebase uses flat naming
 *     (`pzdb__<table>.arrow`) — kept consistent with that rather than adding
 *     directory-handle complexity for no real benefit here.
 *
 *   - ref_count METADATA LIVES IN A PZDB TABLE, NOT A BESPOKE LANCE TABLE.
 *     The Rust version has its own `cas_table` schema. Here, `_cas_registry`
 *     is an ordinary pzdb table (same pattern as `_namespace_registry` in
 *     namespace-registry.ts) — reusing already-tested read/write code instead
 *     of inventing a second on-disk format.
 *
 *   - ENCRYPTION IS NOT IMPLEMENTED HERE. The Rust version optionally encrypts
 *     at rest using a cipher from the OS keychain — there is no equivalent
 *     browser API for that, and building a client-side encryption scheme is a
 *     real, separate security decision, not something to bolt on silently.
 *     `isEncrypted` is always stored `false`; blobs are plaintext in OPFS.
 *
 *   - NO CROSS-DEVICE/CROSS-USER REF-COUNTING. This ref_count only reflects
 *     what THIS device's local pzdb tables reference — it is not, and cannot
 *     be, authoritative across every device/user that might reference the
 *     same content hash once real sync exists. Real cross-device dedup is a
 *     server-side concern (same conclusion as the rest of pzdb's sync design).
 */

import { blake3 } from "@noble/hashes/blake3.js";
import { readAllRows, writeAllRows, runExclusive } from "./opfs-arrow-store";
import { hashBlob } from "./hash-blob";
import type { PzdbRow } from "./schema";

export const CAS_REGISTRY_TABLE = "_cas_registry";

export interface CasEntry {
  hash: string; // bare 64-char hex, no "cas:" prefix — matches CasUri::hash()
  sizeBytes: number;
  mimeType: string | null;
  createdAt: number; // unix millis
  createdBy: string; // which pzdb table/service wrote this blob
  refCount: number;
  isEncrypted: boolean;
}

function opfsBlobFileName(hash: string): string {
  return `cas__${hash}`;
}

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle> {
  return navigator.storage.getDirectory();
}

function hashBytes(bytes: Uint8Array): string {
  const digest = blake3(bytes);
  return Array.from(digest)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function readEntry(hash: string): Promise<CasEntry | null> {
  const rows = await readAllRows(CAS_REGISTRY_TABLE);
  const row = rows.find((r) => r.id === hash);
  if (!row) return null;
  return JSON.parse(row.body) as CasEntry;
}

async function writeEntry(entry: CasEntry): Promise<void> {
  const rows = await readAllRows(CAS_REGISTRY_TABLE);
  const existingIndex = rows.findIndex((r) => r.id === entry.hash);

  const row: PzdbRow = {
    id: entry.hash,
    rev: `1-${entry.hash}`, // deterministic, content-addressed — same convention as namespace-registry.ts
    revGeneration: 1,
    parentRev: null,
    isDeleted: false,
    seq: null,
    type: "CasEntry",
    contextRef: null,
    embedding: null,
    body: JSON.stringify(entry),
  };

  if (existingIndex === -1) {
    rows.push(row);
  } else {
    rows[existingIndex] = row;
  }
  await writeAllRows(CAS_REGISTRY_TABLE, rows);
}

/**
 * Stores a blob, deduplicated by content hash. If identical bytes already
 * exist, this increments the existing entry's ref_count instead of writing a
 * second copy — matching PlatformCas::put's dedup behavior.
 *
 * Returns the CAS URI (`cas:<hash>`) and whether this call created a NEW blob
 * (false means it deduplicated against existing content).
 */
export async function put(
  bytes: Uint8Array,
  mimeType: string | null,
  createdBy: string
): Promise<{ casUri: string; isNew: boolean }> {
  const hash = hashBytes(bytes);

  // The whole read-check-write sequence must be one atomic unit against the
  // registry table — see opfs-arrow-store.ts's runExclusive doc comment for
  // the real race this closes (two concurrent put()/deref() calls both
  // reading the same "before" state and one silently clobbering the other's
  // write).
  return runExclusive(CAS_REGISTRY_TABLE, async () => {
    const existing = await readEntry(hash);

    if (existing) {
      await writeEntry({ ...existing, refCount: existing.refCount + 1 });
      return { casUri: `cas:${hash}`, isNew: false };
    }

    const root = await getOpfsRoot();
    const fileHandle = await root.getFileHandle(opfsBlobFileName(hash), { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(bytes as BufferSource);
    await writable.close();

    await writeEntry({
      hash,
      sizeBytes: bytes.length,
      mimeType,
      createdAt: Date.now(),
      createdBy,
      refCount: 1,
      isEncrypted: false,
    });

    return { casUri: `cas:${hash}`, isNew: true };
  });
}

/** Default chunk size for streaming reads/writes and chunked upload. 4 MB is
 *  large enough that per-chunk overhead is negligible and small enough that a
 *  failed chunk is cheap to retry. */
export const CHUNK_SIZE = 4 * 1024 * 1024;

/**
 * Stores a blob from a File/Blob WITHOUT ever holding it entirely in memory —
 * the large-file counterpart to put().
 *
 * Two passes over the source, deliberately:
 *   1. Hash it incrementally (blake3.create() + update() per slice). Verified
 *      byte-identical to one-shot hashing — a content address computed this
 *      way is the same one put() would produce for the same bytes.
 *   2. Only if the hash is NEW, stream it into OPFS slice by slice.
 * Two passes rather than one because the content address isn't known until
 * every byte has been read, and OPFS has no rename to promote a temp file.
 * Reading twice is cheap (measured ~170 ms/20 MB); the second pass is skipped
 * entirely on a dedup hit, which is the common case for re-uploads.
 *
 * THREADING: hashing runs in a Web Worker when one is available (see
 * hash-blob.ts), so a large file no longer freezes the UI. It falls back to
 * inline hashing where Worker construction isn't possible — same hash either
 * way, only the thread differs. Hashing is CPU-bound at roughly 7.7 MB/s
 * regardless of thread, so `onProgress` matters for anything sizeable.
 */
export async function putFromBlob(
  blob: Blob,
  mimeType: string | null,
  createdBy: string,
  onProgress?: (bytesHashed: number, totalBytes: number) => void
): Promise<{ casUri: string; isNew: boolean }> {
  // ── Pass 1: incremental hash, off the main thread where possible ──
  const hash = await hashBlob(blob, { chunkSize: CHUNK_SIZE, onProgress });

  return runExclusive(CAS_REGISTRY_TABLE, async () => {
    const existing = await readEntry(hash);
    if (existing) {
      await writeEntry({ ...existing, refCount: existing.refCount + 1 });
      return { casUri: `cas:${hash}`, isNew: false };
    }

    // ── Pass 2: stream into OPFS, slice by slice ──
    const root = await getOpfsRoot();
    const fileHandle = await root.getFileHandle(opfsBlobFileName(hash), { create: true });
    const writable = await fileHandle.createWritable();
    for (let offset = 0; offset < blob.size; offset += CHUNK_SIZE) {
      const slice = blob.slice(offset, Math.min(offset + CHUNK_SIZE, blob.size));
      await writable.write(new Uint8Array(await slice.arrayBuffer()) as BufferSource);
    }
    await writable.close();

    await writeEntry({
      hash,
      sizeBytes: blob.size,
      mimeType,
      createdAt: Date.now(),
      createdBy,
      refCount: 1,
      isEncrypted: false,
    });

    return { casUri: `cas:${hash}`, isNew: true };
  });
}

/**
 * Stores a blob by consuming a ReadableStream directly into OPFS — the
 * counterpart to putFromBlob for content arriving over the network rather
 * than already sitting in a local Blob. Bytes are written to disk AS THEY
 * ARRIVE; the full response is never assembled in a JS-heap Uint8Array at
 * any point, which is the real difference from the old downloadBlob (see
 * blob-sync.ts), that called `res.arrayBuffer()` and held the entire blob
 * in memory before anything reached disk.
 *
 * `expectedHash` must be known up front (the caller is fetching content
 * BY hash, so it already is) — this lets the hash be verified
 * incrementally as bytes stream in, rather than requiring a second pass
 * the way putFromBlob's unknown-content case does. A mismatch means the
 * server sent something other than what was asked for — the partial file
 * is deleted and this throws rather than silently caching bad content
 * under a hash that doesn't actually describe it (the entire point of
 * content-addressing is that the address IS a promise about the bytes).
 */
export async function putFromStream(
  stream: ReadableStream<Uint8Array>,
  expectedHash: string,
  mimeType: string | null,
  createdBy: string
): Promise<{ casUri: string; isNew: boolean; sizeBytes: number }> {
  return runExclusive(CAS_REGISTRY_TABLE, async () => {
    const existing = await readEntry(expectedHash);
    if (existing) {
      // Dedup hit — someone else already has this content locally. Drain
      // the stream so the underlying response is properly closed, but
      // there's nothing to write.
      await stream.cancel();
      await writeEntry({ ...existing, refCount: existing.refCount + 1 });
      return { casUri: `cas:${expectedHash}`, isNew: false, sizeBytes: existing.sizeBytes };
    }

    const root = await getOpfsRoot();
    const fileHandle = await root.getFileHandle(opfsBlobFileName(expectedHash), { create: true });
    const writable = await fileHandle.createWritable();
    const hasher = blake3.create();
    let sizeBytes = 0;

    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await writable.write(value as BufferSource);
        hasher.update(value);
        sizeBytes += value.byteLength;
      }
    } finally {
      await writable.close();
    }

    const actualHash = Array.from(hasher.digest())
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    if (actualHash !== expectedHash) {
      await root.removeEntry(opfsBlobFileName(expectedHash)).catch(() => {});
      throw new Error(
        `putFromStream: integrity check failed — expected ${expectedHash}, got ${actualHash}`
      );
    }

    await writeEntry({
      hash: expectedHash,
      sizeBytes,
      mimeType,
      createdAt: Date.now(),
      createdBy,
      refCount: 1,
      isEncrypted: false,
    });

    return { casUri: `cas:${expectedHash}`, isNew: true, sizeBytes };
  });
}

/**
 * Opens a writable for RANDOM-ACCESS (positioned) writes — for a caller
 * that needs to write a file's bytes out of order, which putFromStream's
 * sequential `writable.write(value)` can't do. The one real caller is
 * parallel ranged download (blob-sync.ts's downloadBlobChunked): several
 * byte ranges arrive concurrently, in whatever order their requests
 * happen to finish, and each has to land at ITS OWN offset regardless.
 *
 * Deliberately a low-level escape hatch, not a full CAS operation —
 * unlike put()/putFromBlob()/putFromStream(), this does NOT verify or
 * register anything. The caller must write every byte and close the
 * stream, then call registerExistingFile to verify + register — keeping
 * "how bytes got written" (HTTP ranges, blob-sync.ts's concern) separate
 * from "is this content trustworthy" (cas.ts's concern).
 */
export async function openRangedWrite(hash: string): Promise<FileSystemWritableFileStream> {
  const root = await getOpfsRoot();
  const fileHandle = await root.getFileHandle(opfsBlobFileName(hash), { create: true });
  return fileHandle.createWritable({ keepExistingData: false });
}

/**
 * Verifies and registers a file that's ALREADY been written to OPFS under
 * `hash` (by openRangedWrite, or anything else) — the write and the
 * verify/register step are deliberately separate here, unlike
 * put()/putFromBlob()/putFromStream() which do both in one call, because
 * a ranged download's writes don't complete in an order this module
 * could verify incrementally.
 *
 * Re-hashes the WHOLE file after writing (via hashBlob, the same
 * incremental hasher uploads use) rather than trusting the ranges were
 * assembled correctly — for content-addressed storage, "the address is a
 * promise about the bytes" only holds if something actually checks it.
 * A mismatch deletes the file and throws, same as putFromStream.
 */
export async function registerExistingFile(
  hash: string,
  mimeType: string | null,
  createdBy: string
): Promise<{ casUri: string; isNew: boolean; sizeBytes: number }> {
  return runExclusive(CAS_REGISTRY_TABLE, async () => {
    const root = await getOpfsRoot();
    const fileHandle = await root.getFileHandle(opfsBlobFileName(hash));
    const file = await fileHandle.getFile();

    const actualHash = await hashBlob(file, { chunkSize: CHUNK_SIZE });
    if (actualHash !== hash) {
      await root.removeEntry(opfsBlobFileName(hash)).catch(() => {});
      throw new Error(
        `registerExistingFile: integrity check failed — expected ${hash}, got ${actualHash}`
      );
    }

    const existing = await readEntry(hash);
    if (existing) {
      await writeEntry({ ...existing, refCount: existing.refCount + 1 });
      return { casUri: `cas:${hash}`, isNew: false, sizeBytes: existing.sizeBytes };
    }

    await writeEntry({
      hash,
      sizeBytes: file.size,
      mimeType,
      createdAt: Date.now(),
      createdBy,
      refCount: 1,
      isEncrypted: false,
    });
    return { casUri: `cas:${hash}`, isNew: true, sizeBytes: file.size };
  });
}

/**
 * Returns a blob's OPFS File handle WITHOUT reading its bytes into memory —
 * the counterpart to get() for large blobs.
 *
 * A File is a Blob, so callers can `.slice()` it (verified zero-copy: ~1.5 ms
 * to carve 20 MB into 5 slices) or hand it straight to fetch() as a request
 * body, letting the browser stream it from disk. Prefer this over get() for
 * anything that might be large.
 */
export async function getBlob(casUriOrHash: string): Promise<File> {
  const hash = casUriOrHash.replace(/^cas:/, "");
  const root = await getOpfsRoot();
  const fileHandle = await root.getFileHandle(opfsBlobFileName(hash));
  return fileHandle.getFile();
}

/** Reads a blob's raw bytes back by its CAS URI (`cas:<hash>` or bare hash).
 *  Loads the ENTIRE blob into memory — use getBlob() for large content. */
export async function get(casUriOrHash: string): Promise<Uint8Array> {
  const hash = casUriOrHash.replace(/^cas:/, "");
  const root = await getOpfsRoot();
  const fileHandle = await root.getFileHandle(opfsBlobFileName(hash));
  const file = await fileHandle.getFile();
  return new Uint8Array(await file.arrayBuffer());
}

/**
 * Decrements a blob's ref_count. When it reaches 0, the blob and its registry
 * entry are deleted immediately — matching PlatformCas::deref's "delete when
 * ref_count hits 0" behavior.
 */
export async function deref(casUriOrHash: string): Promise<void> {
  const hash = casUriOrHash.replace(/^cas:/, "");

  return runExclusive(CAS_REGISTRY_TABLE, async () => {
    const existing = await readEntry(hash);
    if (!existing) return; // already gone — deref on an unknown hash is a no-op, not an error

    if (existing.refCount <= 1) {
      const root = await getOpfsRoot();
      try {
        await root.removeEntry(opfsBlobFileName(hash));
      } catch (e) {
        // Already gone (e.g. storage eviction beat us to it) — the registry
        // entry still needs cleaning up below, so don't bail out here.
        if (!(e instanceof DOMException && e.name === "NotFoundError")) throw e;
      }
      const rows = await readAllRows(CAS_REGISTRY_TABLE);
      await writeAllRows(
        CAS_REGISTRY_TABLE,
        rows.filter((r) => r.id !== hash)
      );
    } else {
      await writeEntry({ ...existing, refCount: existing.refCount - 1 });
    }
  });
}

/** Looks up a blob's metadata (size, mime, ref_count) without reading its bytes. */
export async function stat(casUriOrHash: string): Promise<CasEntry | null> {
  return readEntry(casUriOrHash.replace(/^cas:/, ""));
}

// NOTE: unlike namespace-registry.ts's registerContext, entries here are
// never enqueued for sync — ref_count is purely local bookkeeping, not a
// document meant to sync to a server. See this file's top comment for why
// cross-device ref-counting isn't attempted here.
