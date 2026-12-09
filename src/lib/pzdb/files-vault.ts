/**
 * files-vault.ts
 * ────────────────
 * The browser-side mirror of `FilesService` (przma-files-desktop's real,
 * shipping Rust orchestrator — `przma-files/src/lib.rs`). Same operations,
 * same field shape, same dedup/ref-count behavior — backed by pzdb (OPFS +
 * Arrow) and cas.ts instead of Lance + a real on-disk CAS.
 *
 * This is NOT a test/demo API — it's the same surface the desktop app's
 * `list_files`/`upload_file`/`delete_file`/`get_file_content`/`get_cas_stats`
 * Tauri commands expose, so a UI screen can be built against this the same
 * way the desktop app's App.tsx is built against those commands.
 *
 * FIELD-BY-FIELD MAPPING TO THE REAL FileRecord (przma-files/src/models.rs):
 *   id, did, space, name, path, mimeType, sizeBytes, contentCas,
 *   thumbnailCas, currentVersion, tags, sourceUri, isPublic, isEncrypted,
 *   syncMode, uploadStatus, chunkCount, chunksReceived, synced, createdAt,
 *   updatedAt — all present, same meaning. Two fields are deliberately NOT
 *   carried over as real behavior:
 *     - `embedding` (768-dim vector): stored as `null`, same reason as every
 *       other embedding field in this codebase — computed server-side, never
 *       by the client (see ARCHITECTURE.md §8.4, discussed at length earlier).
 *     - `versionsJson`: kept as a single-entry array matching FileRecord::new
 *       exactly (this file doesn't implement file version history beyond
 *       what the real constructor does for a first upload).
 *
 * WHAT'S GENUINELY DIFFERENT FROM THE DESKTOP APP, AND WHY:
 *   - `isEncrypted` is always false — no browser equivalent of the OS
 *     keychain-backed at-rest cipher `FilesService::new` uses. Real gap, not
 *     hidden (see cas.ts's own top comment).
 *   - `synced`/upload_status bookkeeping reuses pzdb's own pending-write
 *     queue (sync-state.ts) rather than a bespoke sync_queue Lance table —
 *     same "reuse what's already tested" reasoning as the rest of pzdb.
 *   - Dedup ("same name + same content hash in this space → reuse the
 *     existing record") is reimplemented here to match persist_record's real
 *     logic in przma-files/src/lib.rs line-for-line, not simplified away.
 */

import { readDocuments, writeDocument, deleteDocument, readLatestIncludingDeleted } from "./pzdb-resolver";
import {
  put as casPut,
  putFromBlob as casPutFromBlob,
  get as casGet,
  deref as casDeref,
  stat as casStat,
  getBlob as casGetBlob,
  putFromStream as casPutFromStream,
} from "./cas";
import { uploadBlobChunked, downloadBlobChunked, DEFAULT_PARALLELISM, type UploadProgress } from "./blob-sync";
import { mapWithConcurrency } from "./concurrency";
import { getPendingWrites } from "./sync-state";
import { blobTransport } from "./endpoints";
import { isSyncableSpace, pullBlob, pushBlob, listRemoteFiles, fitsUpload } from "../backend/vault-sync";
import { isBackupName } from "./device-backup";
import { getVaultKey, isEncryptionConfigured, VaultLockedError } from "./vault-lock";
import { decryptBytes, encryptBlob, encryptBytes, isEncryptedBlob, isEncryptedBytes, plainSizeOfSealed } from "./vault-cipher";
import { redactFileName } from "./activity-log";
import { isRemoved, markRemoved, unmarkRemoved } from "./removed-files";
import { features } from "../features";

export type FileSpace = "core" | "commons" | "circle";

// ── encryption at rest ─────────────────────────────────────────────────────
// Only the private Core space is encrypted: Commons files are public by design.
// What is encrypted is the file's CONTENT. Its name, type, size and dates stay
// readable, here and on the server.

/** Does this person's new Core content get encrypted? */
function mustEncrypt(did: string, space: FileSpace): boolean {
  return features.vaultEncryption && space === "core" && isEncryptionConfigured(did);
}

function requireVaultKey(): Uint8Array {
  const key = getVaultKey();
  if (!key) throw new VaultLockedError();
  return key;
}

/** Decrypts stored bytes when they are one of our encrypted blobs. */
async function openIfSealed(record: { isEncrypted?: boolean }, bytes: Uint8Array): Promise<Uint8Array> {
  if (record.isEncrypted === false || !isEncryptedBytes(bytes)) return bytes;
  return decryptBytes(requireVaultKey(), bytes);
}

export interface FileRecord {
  id: string;
  did: string;
  space: FileSpace;
  name: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  contentCas: string;
  thumbnailCas: string | null;
  currentVersion: number;
  tags: string[];
  sourceUri: string | null;
  isPublic: boolean;
  isEncrypted: boolean;
  uploadStatus: "complete" | "pending";
  /** The backend's (SHA-256) name for this file's bytes, set once they are uploaded.
   *  contentCas stays the local BLAKE3 name; see lib/backend/vault-sync.ts. */
  serverCas?: string | null;
  chunkCount: number | null;
  chunksReceived: number | null;
  synced: boolean;
  createdAt: string; // ISO — matches DateTime<Utc>'s wire format
  updatedAt: string;
}

const FILES_ADDRESS_PREFIX = "pzdb://"; // caller supplies the vault; table is always "files"

function filesAddress(vault: string): string {
  return `${FILES_ADDRESS_PREFIX}${vault}/files`;
}

function isPublicForSpace(space: FileSpace): boolean {
  return space === "commons"; // matches FileRecord::new: is_public = matches!(space, Space::Commons)
}

/**
 * Upload a file: CAS-dedup the blob, then create (or reuse) its FileRecord —
 * mirrors FilesService::add_file / persist_record exactly, including the
 * "same name + same content hash in this space → don't duplicate" dedup.
 */
export async function addFile(
  vault: string,
  did: string,
  name: string,
  path: string,
  space: FileSpace,
  mimeType: string,
  content: Uint8Array
): Promise<FileRecord> {
  const encrypt = mustEncrypt(did, space);
  const stored = encrypt ? await encryptBytes(requireVaultKey(), content) : content;
  const { casUri, isNew } = await casPut(stored, mimeType, "files");
  return persistRecord(vault, did, name, path, space, mimeType, content.length, casUri, isNew, encrypt);
}

/**
 * Streaming counterpart to addFile — takes a Blob/File and never holds it
 * entirely in memory (incremental hash + chunked OPFS write via
 * cas.putFromBlob). This is what UI upload paths should call: an
 * `<input type="file">` hands you a File, and passing it straight through
 * avoids the `new Uint8Array(await f.arrayBuffer())` round trip that buffers
 * the whole thing.
 *
 * ⚠️ Hashing runs on the calling thread and is CPU-bound (~7.7 MB/s measured,
 * pure-JS BLAKE3). Pass `onHashProgress` to drive a progress indicator, and
 * see cas.putFromBlob's note about moving this to a Web Worker for large files.
 */
export async function addFileFromBlob(
  vault: string,
  did: string,
  name: string,
  path: string,
  space: FileSpace,
  blob: Blob,
  onHashProgress?: (bytesHashed: number, totalBytes: number) => void
): Promise<FileRecord> {
  const mimeType = blob.type || "application/octet-stream";
  const encrypt = mustEncrypt(did, space);
  const stored = encrypt ? await encryptBlob(requireVaultKey(), blob) : blob;
  const { casUri, isNew } = await casPutFromBlob(stored, mimeType, "files", onHashProgress);
  return persistRecord(vault, did, name, path, space, mimeType, blob.size, casUri, isNew, encrypt);
}

/**
 * Shared tail of both add paths — mirrors persist_record in
 * przma-files/src/lib.rs, including its dedup branch.
 */
async function persistRecord(
  vault: string,
  did: string,
  name: string,
  path: string,
  space: FileSpace,
  mimeType: string,
  sizeBytes: number,
  casUri: string,
  isNew: boolean,
  isEncrypted = false,
  /** Restoring: keep the id the file has on the server, so it stays one file everywhere. */
  id?: string
): Promise<FileRecord> {
  if (!isNew) {
    // Mirror persist_record's dedup: an identical blob already exists — check
    // whether a record with the same name already references it in this space
    // before deciding whether this is a true duplicate upload or just a blob
    // that happens to match (e.g. two different files with identical content).
    const existing = await listFiles(vault, space);
    const match = existing.find(
      (f) => f.name === name && f.contentCas.replace(/^cas:/, "") === casUri.replace(/^cas:/, "")
    );
    if (match) {
      // Release the extra ref the put already added, same as the Rust
      // version's `self.cas.deref(...)` in the dedup branch.
      await casDeref(casUri);
      return match;
    }
  }

  const record: FileRecord = {
    id: id ?? crypto.randomUUID(),
    did,
    space,
    name,
    path,
    mimeType,
    sizeBytes,
    contentCas: casUri,
    thumbnailCas: null,
    currentVersion: 1,
    tags: [],
    sourceUri: null,
    isPublic: isPublicForSpace(space),
    isEncrypted,
    uploadStatus: "complete",
    chunkCount: null,
    chunksReceived: null,
    synced: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await writeDocument(filesAddress(vault), record.id, { type: "FileRecord", ...record });
  return record;
}

/**
 * Pushes a file's BLOB to the server using the chunked, resumable protocol,
 * then marks the record synced.
 *
 * Deliberately separate from adding the file: adding is local-first and must
 * always succeed offline, while pushing needs a network and may fail or be
 * interrupted. Calling this again after a failure resumes rather than
 * restarting (see blob-sync.ts), and calling it on an already-synced file is a
 * cheap no-op.
 *
 * NOTE: this syncs the blob only. The file's METADATA row travels through
 * pzdb's own document sync (pushDocuments/syncNow) like any other document —
 * two independent paths, matching how the desktop app separates
 * `push_blob_bytes` from `push_metadata`.
 */
export async function syncFileBlob(
  vault: string,
  id: string,
  opts: { token?: string; did?: string; onProgress?: (p: UploadProgress) => void } = {}
): Promise<{ chunksSent: number; chunksSkipped: number; /** The backend already had these bytes in this space. */ duplicate?: boolean }> {
  // A large upload outlasts the retry timer: join the one already running.
  const key = `${vault}/${id}`;
  let running = uploading.get(key);
  if (!running) {
    running = uploadFileBlob(vault, id, opts).finally(() => uploading.delete(key));
    uploading.set(key, running);
  }
  return running;
}

const uploading = new Map<string, Promise<{ chunksSent: number; chunksSkipped: number; duplicate?: boolean }>>();

async function uploadFileBlob(
  vault: string,
  id: string,
  opts: { token?: string; did?: string; onProgress?: (p: UploadProgress) => void }
): Promise<{ chunksSent: number; chunksSkipped: number; duplicate?: boolean }> {
  const record = await getRecord(vault, id);
  if (!record) throw new Error(`syncFileBlob: no file with id "${id}"`);

  if (blobTransport() === "graphql") {
    // The deployed backend's way: one multipart upload (size-capped, see
    // vault-sync.ts) plus its index row, then remember the server's hash.
    const { serverCas, commons } = await pushBlob(await casGetBlob(record.contentCas), {
      name: record.name,
      mimeType: record.mimeType,
      space: record.space,
      fileId: record.id,
      token: opts.token,
    });
    unmarkRemoved(vault, record.space, serverCas); // uploaded again on purpose
    await markSynced(vault, id, record, serverCas);
    return { chunksSent: 1, chunksSkipped: 0, duplicate: commons === "duplicate" };
  }

  const result = await uploadBlobChunked(record.contentCas, {
    token: opts.token,
    did: opts.did ?? record.did,
    onProgress: opts.onProgress,
  });
  await markSynced(vault, id, record, undefined);
  return { chunksSent: result.chunksSent, chunksSkipped: result.chunksSkipped };
}

/**
 * Brings what the backend has and this browser does not into the local vault (a
 * new browser, a cleared one, or a change made elsewhere). Content is stored
 * under its local BLAKE3 name and recorded with the backend's name. A file
 * keeps ONE record: a newer version made elsewhere replaces the content here,
 * unless this browser has changes of its own not yet uploaded, in which case the
 * other version is added as a separate copy. One failing file never stops the rest.
 */
export function restoreFromBackend(
  vault: string,
  did: string,
  token?: string
): Promise<{ restored: number; skipped: number; failed: number }> {
  // Two screens asking at once must not each download and add the same files.
  let running = restoring.get(vault);
  if (!running) {
    running = restore(vault, did, token).finally(() => restoring.delete(vault));
    restoring.set(vault, running);
  }
  return running;
}

const restoring = new Map<string, Promise<{ restored: number; skipped: number; failed: number }>>();

async function restore(
  vault: string,
  did: string,
  token?: string
): Promise<{ restored: number; skipped: number; failed: number }> {
  let restored = 0;
  let skipped = 0;
  let failed = 0;

  for (const space of ["core", "commons"] as const) {
    const remote = await listRemoteFiles(space, token);
    const local = await listFiles(vault, space);
    const known = new Set(local.map((r) => r.serverCas).filter(Boolean));
    const byId = new Map(local.map((r) => [r.id, r]));
    const usedIds = new Set((await readLatestIncludingDeleted(filesAddress(vault))).map((r) => r.id));

    for (const row of remote) {
      // The server cannot delete, so what was deleted or replaced here is skipped, not re-downloaded.
      if (!row.contentCas || isBackupName(row.name) || known.has(row.contentCas) || isRemoved(vault, space, row.contentCas)) {
        skipped += 1;
        continue;
      }
      try {
        const res = await pullBlob(row.contentCas, { space, token });
        const type = row.mimeType || "application/octet-stream";
        const file = new File([await res.blob()], row.name || row.contentCas, { type });
        // Stored exactly as it came: an encrypted copy must not be encrypted a second time.
        const sealed = await isEncryptedBlob(file);
        const { casUri, isNew } = await casPutFromBlob(file, type, "files");
        const size = sealed ? plainSizeOfSealed(file.size) : file.size;
        const mine = row.id ? byId.get(row.id) : undefined;
        if (mine?.synced) {
          await replaceContent(vault, mine, { name: file.name, mimeType: type, sizeBytes: size, contentCas: casUri, isEncrypted: sealed, serverCas: row.contentCas });
        } else {
          // An id that was used and deleted here cannot be used again.
          const id = row.id && !usedIds.has(row.id) ? row.id : undefined;
          const name = mine ? `${file.name} (other copy)` : file.name;
          const record = await persistRecord(vault, did, name, "/", space, type, size, casUri, isNew, sealed, id);
          await markSynced(vault, record.id, record, row.contentCas);
        }
        known.add(row.contentCas);
        restored += 1;
      } catch (err) {
        failed += 1;
        console.warn(`restoreFromBackend: failed for "${row.name}"`, err);
      }
    }
  }
  return { restored, skipped, failed };
}

/** A newer version from elsewhere: same record, new content. */
async function replaceContent(vault: string, record: FileRecord, next: Partial<FileRecord> & { contentCas: string }): Promise<void> {
  const docs = await readDocuments(filesAddress(vault));
  const doc = docs.find((d) => d.id === record.id);
  if (!doc) return;
  await writeDocument(
    filesAddress(vault),
    record.id,
    {
      type: "FileRecord",
      ...record,
      ...next,
      thumbnailCas: null,
      currentVersion: record.currentVersion + 1,
      synced: true,
      updatedAt: new Date().toISOString(),
    },
    doc.rev as string
  );
  await casDeref(record.contentCas);
}

/** Flags a record as uploaded (and remembers the backend's name for its bytes). */
async function markSynced(vault: string, id: string, record: FileRecord, serverCas: string | undefined): Promise<void> {
  const docs = await readDocuments(filesAddress(vault));
  const doc = docs.find((d) => d.id === id);
  if (!doc) return;
  await writeDocument(
    filesAddress(vault),
    id,
    {
      type: "FileRecord",
      ...record,
      ...(serverCas ? { serverCas } : {}),
      synced: true,
      updatedAt: new Date().toISOString(),
    },
    doc.rev as string
  );
}

/**
 * Pushes every not-yet-synced file's blob in this vault (all spaces).
 *
 * Extracted so it's callable from more than just "right after an upload"
 * (VaultContainer's original use) — a file uploaded while offline needs
 * SOMETHING to retry it once connectivity returns, even if the user never
 * uploads another file. See SyncStatusBar's periodic/reconnect calls to
 * this function — the same offline-first gap pzdb-sync-client.ts's
 * document sync already had (fixed via its own online-guard + reconnect
 * handler) existed here too for blobs, unfixed until now.
 *
 * Never throws — a failed blob stays `synced: false` and is retried by
 * whatever calls this next; same "local-first write must never fail on a
 * sync problem" reasoning as everywhere else in this file.
 *
 * ONE EXCEPTION to "always retry": a record whose blob was never on THIS
 * device at all (metadata synced here, bytes never did — the same gap
 * getFileBytes's download fallback exists for, hit from the opposite
 * direction). Uploading requires reading the blob locally first
 * (uploadBlobChunked -> getBlob), so a device with no local bytes can
 * never complete this upload no matter how many times it's retried — a
 * real bug found live: this loop was retrying such files every 10s,
 * forever, throwing the same NotFoundError each time. Checked with
 * casStat BEFORE attempting, so a permanently-doomed upload is skipped
 * quietly instead of retried as if it might eventually succeed.
 *
 * PARALLEL, not sequential: up to DEFAULT_PARALLELISM files sync their
 * blobs at once (via mapWithConcurrency), instead of one full upload
 * completing before the next even starts. Each file's own blob is still
 * internally chunked+parallel (uploadBlobChunked) — this is a second,
 * outer layer of concurrency across DIFFERENT files, which is where the
 * bigger win is when there are several small-to-medium pending files
 * rather than one huge one.
 */
export async function syncPendingFileBlobs(
  vault: string,
  did: string,
  token?: string
): Promise<{ synced: number; failed: number; skippedNoLocalBlob: number; tooLarge: number }> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { synced: 0, failed: 0, skippedNoLocalBlob: 0, tooLarge: 0 }; // offline — nothing to attempt right now
  }

  const spaces: FileSpace[] = ["core", "commons", "circle"];
  let synced = 0;
  let failed = 0;
  let skippedNoLocalBlob = 0;
  let tooLarge = 0;

  for (const space of spaces) {
    // Circle files have no storage space on the backend yet; retrying them
    // would only fail forever, so they stay local.
    if (blobTransport() === "graphql" && !isSyncableSpace(space)) continue;
    const records = await listFiles(vault, space);
    const pending = records.filter((r) => !r.synced);

    const toSync: FileRecord[] = [];
    for (const record of pending) {
      // Too big to ever go up: it stays on this device instead of being tried for ever.
      if (blobTransport() === "graphql" && !fitsUpload(record.sizeBytes)) {
        tooLarge += 1;
        continue;
      }
      // After a refusal (quota, server limit) wait longer each time, up to ten minutes.
      if ((backoff.get(`${record.id}:${record.contentCas}`)?.until ?? 0) > Date.now()) continue;
      const localEntry = await casStat(record.contentCas);
      if (!localEntry) {
        // Nothing to push from this device — re-download it first (see
        // getFileBytes) if it's needed here, then it'll sync normally.
        skippedNoLocalBlob += 1;
        continue;
      }
      toSync.push(record);
    }

    // mapWithConcurrency never throws here — each task catches its own
    // error, same "never fail the batch over one file" contract the old
    // sequential for-loop had.
    await mapWithConcurrency(toSync, DEFAULT_PARALLELISM, async (record) => {
      const key = `${record.id}:${record.contentCas}`;
      try {
        await syncFileBlob(vault, record.id, { did, token });
        backoff.delete(key);
        synced += 1;
      } catch (err) {
        failed += 1;
        const tries = (backoff.get(key)?.tries ?? 0) + 1;
        backoff.set(key, { tries, until: Date.now() + Math.min(10_000 * 2 ** (tries - 1), 600_000) });
        console.warn(`syncPendingFileBlobs: failed for "${record.name}" — will retry later`, err);
      }
    });
  }

  return { synced, failed, skippedNoLocalBlob, tooLarge };
}

const backoff = new Map<string, { tries: number; until: number }>();

/** Files still to be uploaded, and files that never can be. */
export async function uploadSummary(vault: string): Promise<{ waiting: number; tooLarge: number }> {
  let waiting = 0;
  let tooLarge = 0;
  for (const space of ["core", "commons"] as const) {
    for (const record of await listFiles(vault, space)) {
      if (record.synced) continue;
      if (blobTransport() === "graphql" && !fitsUpload(record.sizeBytes)) tooLarge += 1;
      else waiting += 1;
    }
  }
  return { waiting, tooLarge };
}

/**
 * Replaces a file's content with an edited version — same id, so every
 * existing reference to it (canvas placements, activity entries) stays
 * valid; only `contentCas`/`mimeType`/`sizeBytes`/`currentVersion` change.
 *
 * The old blob is derefed AFTER the new one is put, not before, so a ref
 * count never dips through zero for content that happens to be shared
 * (e.g. saving back out unedited bytes hashes to the same blob — casPut
 * increments its ref, then this deref brings it right back down, a
 * correct net no-op rather than a use-after-free window).
 *
 * This is a real new version (a genuine new CAS blob, new revision) — not
 * an overlay — matching how Vault already treats file identity. It does
 * not keep prior versions browsable; that's a real, separate feature this
 * doesn't attempt.
 */
export async function saveNewVersion(
  vault: string,
  id: string,
  content: Uint8Array,
  mimeType: string
): Promise<FileRecord> {
  const record = await getRecord(vault, id);
  if (!record) throw new Error(`saveNewVersion: no file with id "${id}"`);

  // A file that is encrypted stays encrypted, and Core files are encrypted once it is switched on.
  const encrypt = record.isEncrypted || mustEncrypt(record.did, record.space);
  const stored = encrypt ? await encryptBytes(requireVaultKey(), content) : content;
  const { casUri } = await casPut(stored, mimeType, "files");
  await casDeref(record.contentCas);

  const updated: FileRecord = {
    ...record,
    isEncrypted: encrypt,
    contentCas: casUri,
    mimeType,
    sizeBytes: content.length,
    currentVersion: record.currentVersion + 1,
    thumbnailCas: null,
    synced: false,
    updatedAt: new Date().toISOString(),
  };

  const docs = await readDocuments(filesAddress(vault));
  const doc = docs.find((d) => d.id === id);
  await writeDocument(filesAddress(vault), id, { type: "FileRecord", ...updated }, doc!.rev as string);
  return updated;
}

/**
 * Fetches a file's bytes — local CAS first, falling back to a server
 * download (streamed straight into CAS, not buffered — see blob-sync.ts's
 * downloadBlobToCas) on a local miss.
 *
 * The local miss is the normal case for a file whose FileRecord synced to
 * this device from elsewhere: pzdb sync only ever moved metadata, never
 * blob bytes. Uses `record.did`, the file's ORIGINAL owner, for the
 * download lookup — not any did the caller might pass for other purposes
 * — since that's what the server's S3 key was written under.
 *
 * NOTE on what's actually streamed and what isn't: the NETWORK FETCH and
 * DISK WRITE are streamed end-to-end (downloadBlobToCas/downloadBlobChunked
 * never assemble the whole response in memory). This function's own return
 * value is still a full in-memory Uint8Array, via the final casGet — that
 * read is identical to what a normal LOCAL cache hit already did, and every
 * current caller needs the full bytes anyway (building a Blob for an
 * <img>/<video> src, or an ImageEditor canvas). The fix here is real, it's
 * just scoped to where the memory pressure actually was: a large file no
 * longer sits fully in memory DURING download on top of what's needed to
 * display it — those used to both happen; now only the second one does.
 *
 * Uses downloadBlobChunked (parallel Range requests) rather than the
 * plain single-stream downloadBlobToCas — `sizeBytes` is already known
 * from the synced FileRecord, so there's no extra round trip needed to
 * find it out before deciding how to fetch.
 */
export async function getFileBytes(
  record: Pick<FileRecord, "contentCas" | "mimeType" | "did" | "sizeBytes"> &
    Partial<Pick<FileRecord, "serverCas" | "space" | "isEncrypted">>
): Promise<Uint8Array> {
  return openIfSealed(record, await getStoredBytes(record));
}

/** The bytes exactly as stored (still encrypted if the file is), fetching them if they are not here. */
async function getStoredBytes(
  record: Pick<FileRecord, "contentCas" | "mimeType" | "did" | "sizeBytes"> & Partial<Pick<FileRecord, "serverCas" | "space">>
): Promise<Uint8Array> {
  try {
    return await casGet(record.contentCas);
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "NotFoundError")) throw e;
  }

  const hash = record.contentCas.replace(/^cas:/, "");
  if (blobTransport() === "graphql") {
    if (!record.serverCas) {
      throw new Error(`getFileBytes: "${record.contentCas}" is not on this device and has no backend copy recorded`);
    }
    const res = await pullBlob(record.serverCas, { space: (record.space ?? "core") as FileSpace, ownerDid: record.did });
    // putFromStream checks the downloaded bytes against the local BLAKE3 name.
    await casPutFromStream(res.body!, hash, record.mimeType, "backend-download");
  } else {
    await downloadBlobChunked(hash, record.did, record.sizeBytes, record.mimeType);
  }
  return casGet(record.contentCas); // now local — same cost as any cache hit
}

/**
 * Fetches several files' bytes AT ONCE, up to DEFAULT_PARALLELISM
 * downloads in flight simultaneously — the missing symmetric counterpart
 * to syncPendingFileBlobs (which does exactly this on the UPLOAD side).
 * Without this, a screen needing N missing files' bytes (e.g. rendering a
 * canvas board where several cards just synced their metadata but not
 * yet their bytes) fetches them one after another; this fetches them
 * together.
 *
 * A single file's own failure doesn't fail the batch — same "don't let
 * one bad file break everything else" contract as syncPendingFileBlobs.
 * Returned in the SAME ORDER as `records`, with `null` at any index that
 * failed, so callers can zip results back against their input list.
 */
export async function getManyFileBytes(
  records: Pick<FileRecord, "id" | "contentCas" | "mimeType" | "did" | "sizeBytes">[]
): Promise<(Uint8Array | null)[]> {
  return mapWithConcurrency(records, DEFAULT_PARALLELISM, async (record) => {
    try {
      return await getFileBytes(record);
    } catch (err) {
      console.warn(`getManyFileBytes: failed for file "${record.id}"`, err);
      return null;
    }
  });
}

/**
 * Encrypts the Core files that are still stored in the clear on this device.
 *
 * NOTE: a copy that was ALREADY uploaded to the server stays there unencrypted
 * (the backend offers no way to delete stored file content), so the caller is
 * told how many files that applies to.
 */
export async function encryptExistingFiles(
  vault: string
): Promise<{ encrypted: number; failed: number; alreadyOnServer: number }> {
  const key = requireVaultKey();
  let encrypted = 0;
  let failed = 0;
  let alreadyOnServer = 0;

  for (const record of await listFiles(vault, "core")) {
    if (record.isEncrypted) continue;
    try {
      const plain = await getStoredBytes(record);
      if (isEncryptedBytes(plain)) continue;
      const { casUri } = await casPut(await encryptBytes(key, plain), record.mimeType, "files");
      const docs = await readDocuments(filesAddress(vault));
      const doc = docs.find((d) => d.id === record.id);
      if (!doc) throw new Error("record disappeared");
      if (record.synced || record.serverCas) alreadyOnServer += 1;
      // the old, readable server copy must never be restored onto this device again
      if (record.serverCas) markRemoved(vault, record.space, record.serverCas);
      await writeDocument(
        filesAddress(vault),
        record.id,
        // not synced any more: the encrypted copy has to be uploaded
        { type: "FileRecord", ...record, contentCas: casUri, isEncrypted: true, synced: false, serverCas: null, updatedAt: new Date().toISOString() },
        doc.rev as string
      );
      await casDeref(record.contentCas); // only now is the plain copy released
      // the activity log is not encrypted: it must stop naming this file
      await redactFileName(vault, record.name).catch((err) => console.warn("could not redact the activity log", err));
      encrypted += 1;
    } catch (err) {
      failed += 1;
      console.warn(`encryptExistingFiles: failed for "${record.name}"`, err);
    }
  }
  return { encrypted, failed, alreadyOnServer };
}

/** What the Vault screen needs to know about encryption on this device. */
export async function encryptionSummary(vault: string): Promise<{ encrypted: number; plain: number }> {
  const records = await listFiles(vault, "core");
  const encrypted = records.filter((r) => r.isEncrypted).length;
  return { encrypted, plain: records.length - encrypted };
}

/**
 * Why new files must not be added right now, or null when they can be. Stops a file
 * being saved in the clear into a vault that is meant to be encrypted.
 */
export async function addBlockedReason(vault: string, did: string): Promise<string | null> {
  if (!features.vaultEncryption) return null; // new files are not encrypted, so no key is needed to add them
  if (isEncryptionConfigured(did)) {
    return getVaultKey() ? null : "Unlock the vault with your passphrase to add files.";
  }
  const { encrypted } = await encryptionSummary(vault);
  return encrypted > 0 ? "This vault has encrypted files. Enter your recovery code on the Vault screen before adding more." : null;
}

/** Does this key open the encrypted files here? True when there is nothing to check against. */
export async function canOpenWith(vault: string, key: Uint8Array): Promise<boolean> {
  const sample = (await listFiles(vault, "core")).find((r) => r.isEncrypted);
  if (!sample) return true;
  const stored = await getStoredBytes(sample);
  try {
    await decryptBytes(key, stored);
    return true;
  } catch {
    return false;
  }
}

/** Fetch a file's metadata AND its content bytes — mirrors FilesService::get_file. */
export async function getFile(
  vault: string,
  id: string
): Promise<{ record: FileRecord; content: Uint8Array }> {
  const record = await getRecord(vault, id);
  if (!record) throw new Error(`getFile: no file with id "${id}"`);
  const content = await getFileBytes(record);
  return { record, content };
}

/** Fetch a file's metadata only, no blob read — mirrors FilesService::get_record. */
export async function getRecord(vault: string, id: string): Promise<FileRecord | null> {
  const docs = await readDocuments(filesAddress(vault));
  const doc = docs.find((d) => d.id === id);
  return doc ? (doc as unknown as FileRecord) : null;
}

/** List all files in a space — mirrors FilesService::list_files. */
export async function listFiles(vault: string, space: FileSpace): Promise<FileRecord[]> {
  const docs = await readDocuments(filesAddress(vault));
  return docs.filter((d) => d.space === space) as unknown as FileRecord[];
}

export interface OrphanedFile {
  id: string;
  name: string;
  space: FileSpace;
  contentCas: string;
  reason: "blob_missing" | "registry_entry_missing";
}

/**
 * Diagnostic: finds FileRecords whose blob can no longer be read — added
 * after a real user hit "Failed to load blob from OPFS CAS: NotFoundError"
 * in production use that a clean reproduction attempt couldn't trigger (see
 * the investigation in conversation). Two independent failure modes are
 * checked, not just "does the blob load":
 *   - the CAS registry has no entry for this hash at all (the metadata that
 *     tracks ref counts is gone)
 *   - the registry entry exists but the actual OPFS file is missing (most
 *     consistent with browser storage eviction under quota pressure, since
 *     this app never calls navigator.storage.persist() — see requestPersistentStorage
 *     below, added alongside this)
 * Distinguishing the two matters for diagnosing root cause later, even
 * though the user-facing fix (re-upload) is the same either way.
 */
export async function findOrphanedFiles(vault: string): Promise<OrphanedFile[]> {
  const spaces: FileSpace[] = ["core", "commons", "circle"];
  const orphans: OrphanedFile[] = [];

  for (const space of spaces) {
    const records = await listFiles(vault, space);
    for (const record of records) {
      const entry = await casStat(record.contentCas);
      if (!entry) {
        orphans.push({ id: record.id, name: record.name, space, contentCas: record.contentCas, reason: "registry_entry_missing" });
        continue;
      }
      try {
        await casGet(record.contentCas);
      } catch {
        orphans.push({ id: record.id, name: record.name, space, contentCas: record.contentCas, reason: "blob_missing" });
      }
    }
  }

  return orphans;
}

/**
 * Removes broken FileRecords found by findOrphanedFiles — the record is
 * deleted outright, not just flagged, since there's no blob left to recover
 * either way (re-uploading the original file is the only way to get it back).
 *
 * The two reasons need different cleanup:
 *   - "registry_entry_missing": the CAS registry never had this hash, so
 *     there's no ref count to release — deref would just throw. Delete the
 *     record directly.
 *   - "blob_missing": the registry entry is still there (just pointing at a
 *     vanished OPFS file), so it's derefed normally to keep the registry's
 *     bookkeeping consistent, same as a normal deleteFile.
 *
 * Returns how many were actually removed vs. failed, so a caller can surface
 * partial failure instead of assuming all-or-nothing.
 */
export async function cleanupOrphanedFiles(
  vault: string,
  orphans: OrphanedFile[]
): Promise<{ removed: number; failed: { id: string; name: string; error: string }[] }> {
  let removed = 0;
  const failed: { id: string; name: string; error: string }[] = [];

  for (const orphan of orphans) {
    try {
      if (orphan.reason === "blob_missing") {
        await casDeref(orphan.contentCas);
      }
      const docs = await readDocuments(filesAddress(vault));
      const doc = docs.find((d) => d.id === orphan.id);
      if (doc) {
        await deleteDocument(filesAddress(vault), orphan.id, doc.rev as string);
      }
      removed += 1;
    } catch (e) {
      failed.push({ id: orphan.id, name: orphan.name, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return { removed, failed };
}

/**
 * Requests that the browser NOT evict this origin's storage under pressure.
 * Real, standard API (navigator.storage.persist()) — best-effort, and the
 * browser may still say no (it can prompt the user, or silently refuse
 * depending on site engagement heuristics). Call once per session; cheap
 * and idempotent if already granted.
 *
 * This was NOT called anywhere in this codebase before — a real, previously
 * flagged gap (see cas.ts's file-level comments from earlier in this
 * project) that a real orphaned-blob report made worth finally closing.
 */
export async function requestPersistentStorage(): Promise<{ granted: boolean; supported: boolean }> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) {
    return { granted: false, supported: false };
  }
  const granted = await navigator.storage.persist();
  return { granted, supported: true };
}

/** Delete a file: deref its CAS blob, then remove the record — mirrors FilesService::delete_file. */
export async function deleteFile(vault: string, id: string): Promise<void> {
  const record = await getRecord(vault, id);
  if (!record) throw new Error(`deleteFile: no file with id "${id}"`);

  await casDeref(record.contentCas);

  const docs = await readDocuments(filesAddress(vault));
  const doc = docs.find((d) => d.id === id);
  if (record.serverCas) markRemoved(vault, record.space, record.serverCas); // first: it must not come back
  await deleteDocument(filesAddress(vault), id, doc!.rev as string);
}

export interface CasStats {
  totalBlobs: number;
  totalBytes: number;
  totalRefs: number;
  dedupedBytesSaved: number;
}

/**
 * CAS statistics — mirrors the desktop app's get_cas_stats command. Computed
 * by scanning the CAS registry table (cas.ts's `_cas_registry`), same data
 * source the real ref-counting relies on, not a separate tally.
 */
export async function getCasStats(vault: string): Promise<CasStats> {
  const docs = await listFiles(vault, "core")
    .then(async (core) => [
      ...core,
      ...(await listFiles(vault, "commons")),
      ...(await listFiles(vault, "circle")),
    ]);

  let totalBlobs = 0;
  let totalBytes = 0;
  let totalRefs = 0;
  let dedupedBytesSaved = 0;

  const seenHashes = new Set<string>();
  for (const doc of docs) {
    const entry = await casStat(doc.contentCas);
    if (!entry) continue;
    totalRefs += 1;
    if (!seenHashes.has(entry.hash)) {
      seenHashes.add(entry.hash);
      totalBlobs += 1;
      totalBytes += entry.sizeBytes;
    } else {
      dedupedBytesSaved += entry.sizeBytes;
    }
  }

  return { totalBlobs, totalBytes, totalRefs, dedupedBytesSaved };
}

/**
 * Sync status — mirrors the desktop app's get_sync_status command. Reuses
 * pzdb's own pending-write queue (sync-state.ts) rather than a bespoke
 * sync_queue table, per this file's top comment.
 */
export async function getSyncStatus(vault: string): Promise<{ pendingCount: number }> {
  const pending = await getPendingWrites(`${vault}__files`);
  return { pendingCount: pending.length };
}
