'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import VaultScreen from './VaultScreen';
import type { FileRecord as UiFileRecord } from './fileUtils';
import * as filesVault from '@/lib/pzdb/files-vault';
import { fitsUpload, MAX_FILE_BYTES } from '@/lib/backend/vault-sync';
import { logActivitySafely } from '@/lib/pzdb/activity-log';
import { vaultNameFor } from '@/lib/pzdb/vault-naming';
import { mapWithConcurrency } from '@/lib/pzdb/concurrency';
import { DEFAULT_PARALLELISM } from '@/lib/pzdb/blob-sync';
import { syncOnce } from '@/lib/pzdb/pzdb-sync-client';
import { blobTransport, hasRemote } from '@/lib/pzdb/endpoints';
import { configureBackendAuth } from '@/lib/backend/vault-sync';
import './vault.css';
import VaultEncryptionPanel from './VaultEncryptionPanel';
import ShareFileModal from './ShareFileModal';
import { serverFileId } from '@/lib/backend/file-sharing';
import { fileLabel } from '@/lib/note-action';

// Real local backend (przma-couchdb-backend clone, PzdbSyncController) —
// deliberately NOT going through endpoints.ts's pzdbSyncBaseUrl/the
// /api/przma-proxy rewrite, same reasoning as arrow-files-client.ts:
// .env.local already points NEXT_PUBLIC_PRZMA_API_URL at a different,
// remote server for other working features (profile, etc.); redirecting
// that shared config would break those. This is additive, metadata-only,
// local-dev wiring — swap to the real endpoints.ts path once this
// backend is the actual deployed one, not a side-by-side local clone.
const LOCAL_PZDB_SYNC_BACKEND = 'http://localhost:4200';

function localFilesTableName(vault: string): string {
  // Mirrors pzdb-resolver.ts's private localTableName(vault, table) —
  // not exported, so duplicated here rather than changing that file
  // (never modified this session, per the standing rule on
  // pzdb-sync-client.ts and its direct wrappers).
  return `${vault}__files`;
}

/**
 * The real, wired browser replica of przma-files-desktop's Vault screen —
 * extracted as a standalone component (not a page) so it can be embedded
 * either as its own route (/vault) or as one tab inside the full app shell,
 * without duplicating the wiring logic in two places.
 *
 * VAULT NAMING: derived from the real authenticated `did` now that real auth
 * exists (see src/lib/auth.ts) — this matters for real correctness, not just
 * cosmetics: without this, two different logged-in accounts sharing one
 * browser would silently share the same OPFS storage. See vault-naming.ts
 * for the sanitization rule (shared with NotesContainer and everything else
 * that addresses a user's own vault, so it can't drift).
 */
const SPACE: filesVault.FileSpace = 'core';

function toUiRecord(r: filesVault.FileRecord): UiFileRecord {
  return {
    id: r.id,
    did: r.did,
    name: r.name,
    size_bytes: r.sizeBytes,
    mime_type: r.mimeType,
    created_at: r.createdAt,
    content_cas: r.contentCas,
  };
}

export default function VaultContainer({ did, token }: { did: string; token?: string }) {
  const VAULT = vaultNameFor(did);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [files, setFiles] = useState<UiFileRecord[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ current: 0, total: 0, fileName: '' });
  const [status, setStatus] = useState('loading');
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [sharing, setSharing] = useState<{ fileId: string; name: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const records = await filesVault.listFiles(VAULT, SPACE);
    setFiles(records.map(toUiRecord));
  }, [VAULT]);

  useEffect(() => {
    refresh().then(() => setStatus('ready'));
  }, [refresh]);

  // The vault layer downloads missing bytes on demand and has no session of its
  // own, so hand it the current token. On a new browser, also pull in the
  // files the backend already holds for this user.
  useEffect(() => {
    if (blobTransport() !== 'graphql' || !token) return;
    configureBackendAuth(() => token);
    filesVault
      .restoreFromBackend(VAULT, did, token)
      .then((r) => {
        if (r.restored > 0) void refresh();
      })
      .catch((err) => console.warn('restoreFromBackend failed — files stay as they are locally', err));
    return () => configureBackendAuth(null);
  }, [VAULT, did, token, refresh]);

  /**
   * Pushes any not-yet-synced file blobs to the server.
   *
   * Deliberately NOT part of the upload await-chain: adding a file is
   * local-first and must succeed with no network, so a failed push has to
   * leave the file intact and simply stay pending. Chunked upload resumes
   * rather than restarting (see blob-sync.ts), so retrying later is cheap and
   * safe — including after a browser restart.
   */
  const syncPendingBlobs = useCallback(async () => {
    const records = await filesVault.listFiles(VAULT, SPACE);
    const unsynced = records.filter((r) => !r.synced);
    const tooLarge = unsynced.filter((r) => !fitsUpload(r.sizeBytes));
    const pending = unsynced.filter((r) => fitsUpload(r.sizeBytes));
    const hereOnly = tooLarge.length
      ? ` ${tooLarge.map((r) => r.name).join(', ')}: over ${Math.floor(MAX_FILE_BYTES / (1024 * 1024))} MB, kept on this device only.`
      : '';
    if (pending.length === 0) {
      if (hereOnly) setSyncNote(hereOnly.trim());
      return;
    }

    setSyncNote(`syncing ${pending.length} file(s)…`);
    let ok = 0;
    let failed = 0;
    let already = 0;

    for (const r of pending) {
      try {
        const sent = await filesVault.syncFileBlob(VAULT, r.id, { did, token });
        ok++;
        if (sent.duplicate) already++;
      } catch (err) {
        failed++;
        // Surfaced, not swallowed — the file stays pending and will retry.
        console.warn(`syncFileBlob failed for "${r.name}" — will retry later`, err);
      }
    }

    setSyncNote(
      (failed === 0 ? `synced ${ok} file(s)` : `synced ${ok}, ${failed} still pending (will retry)`) +
        (already ? ` · ${already === 1 ? 'one was' : `${already} were`} already in your vault, so nothing was added` : '') +
        hereOnly
    );
    await refresh();
  }, [VAULT, did, token, refresh]);

  /**
   * Pushes the `files` table's METADATA rows (name, size, contentCas,
   * etc. — NOT the blob bytes, see syncPendingBlobs above for that
   * separate path) to the local backend via the real, unmodified
   * pzdb-sync-client.ts — the piece that was previously entirely
   * missing: this component never called it at all, so every upload's
   * metadata stayed local-only forever, regardless of whether the blob
   * synced. Real _bulk_docs/_revs_diff push, same protocol
   * pzdb-test/sync-client's mock-server test already exercises.
   */
  const syncPendingMetadata = useCallback(async () => {
    // The target below is a developer-machine URL; in "none" mode (no remote
    // document sync, e.g. the deployed site) it would point at the VISITOR's
    // own localhost and send their access token there.
    if (!hasRemote('pzdbSync')) return;
    try {
      await syncOnce(
        localFilesTableName(VAULT),
        `${LOCAL_PZDB_SYNC_BACKEND}/api/v1/pzdb/${encodeURIComponent(VAULT)}/files`,
        token
      );
    } catch (err) {
      // Same "local-first must never fail on a sync problem" contract
      // as syncPendingBlobs — metadata stays durably local either way.
      console.warn('syncPendingMetadata failed — will retry on next upload/call', err);
    }
  }, [VAULT, token]);

  const uploadFiles = useCallback(
    async (fileList: File[]) => {
      setVaultError(null);
      const blocked = await filesVault.addBlockedReason(VAULT, did);
      if (blocked) {
        setVaultError(blocked);
        return;
      }
      setIsUploading(true);
      setUploadProgress({ current: 0, total: fileList.length, fileName: '' });
      let completed = 0;

      // PARALLEL, not sequential — up to DEFAULT_PARALLELISM files hash
      // (in Web Workers) and write into local storage (OPFS) at once,
      // instead of one full upload finishing before the next even starts.
      // This is a REAL concurrent-write path now, not just something the
      // underlying lock could tolerate if asked: multiple files' CAS
      // blob + FileRecord writes genuinely overlap in flight.
      //
      // Still safe under concurrency because the lock lives one layer
      // down, not here: cas.ts's put/putFromBlob and pzdb-resolver.ts's
      // writeDocument both go through opfs-arrow-store.ts's runExclusive
      // (same-tab queue + navigator.locks cross-tab), which serializes
      // the actual read-modify-write against each shared OPFS table
      // (`_cas_registry`, this vault's `files` table) no matter how many
      // callers arrive at once. So what parallelizes here is real CPU
      // work (hashing) and I/O wait time across DIFFERENT files; the
      // handful of truly shared, order-sensitive writes still queue
      // correctly underneath, exactly like multiple browser tabs
      // uploading to the same vault already do (see
      // pzdb-test/opfs-concurrency's cross-tab test).
      await mapWithConcurrency(fileList, DEFAULT_PARALLELISM, async (f) => {
        const uploadStart = performance.now();
        const record = await filesVault.addFileFromBlob(VAULT, did, f.name, '/', SPACE, f);
        console.log(`[vault] "${f.name}" (${f.size} bytes) stored locally in ${(performance.now() - uploadStart).toFixed(1)}ms`);
        logActivitySafely(VAULT, { type: 'Upload', summary: `Uploaded ${fileLabel(record)}`, objectType: 'FileRecord', objectId: record.id, actor: did });

        completed += 1;
        setUploadProgress({ current: completed, total: fileList.length, fileName: f.name });
      }).catch((err) => setVaultError(err instanceof Error ? err.message : String(err)));

      setIsUploading(false);
      await refresh();

      // Fire-and-forget: the files are already durably stored locally, so a
      // sync failure here is not an upload failure. Metadata and blob are
      // two independent paths (see each function's own comment) — both
      // fired here, neither blocks the other.
      void syncPendingBlobs();
      void syncPendingMetadata();
    },
    [refresh, VAULT, did, syncPendingBlobs, syncPendingMetadata]
  );

  const onBrowse = () => fileInputRef.current?.click();

  const onFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(e.target.files ?? []);
    e.target.value = ''; // allow re-selecting the same file later
    if (chosen.length > 0) await uploadFiles(chosen);
  };

  const onView = async (f: UiFileRecord) => {
    setVaultError(null);
    try {
      const { content, record } = await filesVault.getFile(VAULT, f.id);
      const blob = new Blob([content as BlobPart], { type: record.mimeType });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
      // Deliberately not revoking immediately — the new tab needs the URL to
      // stay valid; browsers release it when that tab/blob is garbage collected.
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : String(err));
    }
  };

  /** Opens the Share window for one file, once the backend holds it (it names files by its own id). */
  const onShare = async (f: UiFileRecord) => {
    setVaultError(null);
    setSyncNote(null);
    if (!token) return setVaultError('Sign in again to share files.');
    try {
      const record = await filesVault.getRecord(VAULT, f.id);
      if (!record) return;
      if (record.isEncrypted) {
        return setVaultError(`“${record.name}” is encrypted in your vault, so people could not open a shared copy. Sharing works for files that are not encrypted.`);
      }
      if (!record.serverCas) return setSyncNote(`“${record.name}” is not uploaded yet. Press Refresh, then share it.`);
      const fileId = await serverFileId(record.serverCas, token);
      if (!fileId) return setSyncNote(`The server does not list “${record.name}” yet. Press Refresh and try again in a moment.`);
      setSharing({ fileId, name: record.name });
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : String(err));
    }
  };
  const onShareMany = (picked: UiFileRecord[]) =>
    picked.length === 1 ? void onShare(picked[0]) : setSyncNote('Share files one at a time: choose a single file.');

  /** The backend cannot delete, so say what really happened to a file that had been uploaded. */
  const noteServerCopies = (count: number) => {
    if (count === 0) return;
    setSyncNote(
      `Removed from this device. ${count === 1 ? 'A copy stays' : `${count} copies stay`} on the server: it cannot be deleted from here.`
    );
  };

  const onDelete = async (id: string) => {
    // read it before it is gone: whether it was encrypted decides how it is logged
    const record = await filesVault.getRecord(VAULT, id);
    await filesVault.deleteFile(VAULT, id);
    await refresh();
    noteServerCopies(record?.serverCas ? 1 : 0);
    if (record) {
      logActivitySafely(VAULT, { type: 'Delete', summary: `Deleted ${fileLabel(record)}`, objectType: 'FileRecord', objectId: id, actor: did });
    }
  };

  const deleteAllOf = async (targets: UiFileRecord[]) => {
    let onServer = 0;
    for (const f of targets) {
      if ((await filesVault.getRecord(VAULT, f.id))?.serverCas) onServer += 1;
      await filesVault.deleteFile(VAULT, f.id);
    }
    await refresh();
    noteServerCopies(onServer);
  };

  const onDeleteMany = (targets: UiFileRecord[]) => deleteAllOf(targets);
  const onDeleteAll = () => deleteAllOf(files);

  return (
    <div data-testid="vault-status" data-status={status}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={onFileInputChange}
        data-testid="vault-file-input"
      />
      <div className="oli-content-inner" style={{ paddingBottom: 0 }}>
        <VaultEncryptionPanel vault={VAULT} did={did} fileCount={files.length} onChanged={() => { setVaultError(null); void refresh(); void syncPendingBlobs(); }} />
      </div>
      {vaultError && (
        <div className="auth-msg error" role="alert" data-testid="vault-error" style={{ margin: '0 15px 8px' }}>
          {vaultError}
        </div>
      )}
      <VaultScreen
        files={files}
        isUploading={isUploading}
        uploadProgress={uploadProgress}
        onBrowse={onBrowse}
        onDropFiles={uploadFiles}
        // Refresh also retries any pending pushes — the natural moment a user
        // expects "catch up with the server" to happen.
        onRefresh={async () => {
          await refresh();
          await syncPendingBlobs();
        }}
        onDeleteAll={onDeleteAll}
        onView={onView}
        onShare={onShare}
        onDelete={onDelete}
        onDeleteMany={onDeleteMany}
        onShareMany={onShareMany}
      />
      {sharing && token && (
        <ShareFileModal fileId={sharing.fileId} name={sharing.name} token={token} onClose={() => setSharing(null)} onDone={(note) => setSyncNote(note)} />
      )}
      {syncNote && (
        <p
          data-testid="vault-sync-note"
          style={{ padding: '0 24px', fontSize: 12, opacity: 0.75, fontFamily: 'monospace' }}
        >
          {syncNote}
        </p>
      )}
    </div>
  );
}
