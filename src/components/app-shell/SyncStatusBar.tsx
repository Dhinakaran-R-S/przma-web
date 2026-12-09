'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { startSync } from '@/lib/pzdb/pzdb-resolver';
import { getPendingWrites } from '@/lib/pzdb/sync-state';
import { vaultNameFor } from '@/lib/pzdb/vault-naming';
import { hasRemote } from '@/lib/pzdb/endpoints';
import { restoreFromBackend, syncPendingFileBlobs, uploadSummary } from '@/lib/pzdb/files-vault';
import { backUp, backupState, lastBackup, restoreBackup, type BackupState } from '@/lib/pzdb/device-backup';
import { features } from '@/lib/features';

/**
 * What is saved where, said plainly.
 *
 * Files: uploaded to the backend, retried while they wait.
 * Notes and canvas boards: the backend has no document sync, so they live in
 * this browser; with vault encryption on and unlocked, an encrypted copy is
 * kept in the person's Vault space (device-backup.ts).
 *
 * Where a document-sync server is configured instead, the old "N pending"
 * count of unsent documents is shown.
 */

const SYNC_TABLES = ['files', 'notes', 'notes_body', 'activity', 'canvas_items'];
const SYNC_INTERVAL_MS = 10_000;
const STATUS_POLL_MS = 3_000;
export const BACKUP_INTERVAL_MS = 5 * 60_000;
/** The first backup waits a little, so it does not compete with the app starting up. */
export const FIRST_BACKUP_MS = 20_000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default function SyncStatusBar({ did, token }: { did: string; token?: string }) {
  const vault = vaultNameFor(did);
  const documentSync = hasRemote('pzdbSync');
  // The backup only ever uploads encrypted, so it goes with vault encryption.
  const backups = !documentSync && features.vaultEncryption;
  const [pendingDocs, setPendingDocs] = useState(0);
  const [files, setFiles] = useState({ waiting: 0, tooLarge: 0 });
  const [state, setState] = useState<BackupState>('no-encryption');
  const [backedUpAt, setBackedUpAt] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The token is renewed often; the timers below must not restart each time.
  const tokenRef = useRef(token);
  tokenRef.current = token;

  useEffect(() => {
    const stops = SYNC_TABLES.map((table) => startSync(`pzdb://${vault}/${table}`, SYNC_INTERVAL_MS, token));
    return () => stops.forEach((stop) => stop());
  }, [vault, token]);

  useEffect(() => {
    const retryBlobs = () => {
      void syncPendingFileBlobs(vault, did, tokenRef.current).catch((err) => {
        console.warn('SyncStatusBar: syncPendingFileBlobs failed, will retry on next tick', err);
      });
    };

    retryBlobs(); // catch up on mount — e.g. app reopened after being offline
    const interval = setInterval(retryBlobs, SYNC_INTERVAL_MS);
    window.addEventListener('online', retryBlobs);

    return () => {
      clearInterval(interval);
      window.removeEventListener('online', retryBlobs);
    };
  }, [vault, did]);

  useEffect(() => {
    let cancelled = false;

    const poll = async () => {
      setState(backupState(did));
      setBackedUpAt(lastBackup(did)?.at ?? null);
      try {
        const [summary, docs] = await Promise.all([
          uploadSummary(vault),
          documentSync ? Promise.all(SYNC_TABLES.map((t) => getPendingWrites(`${vault}__${t}`))) : Promise.resolve([]),
        ]);
        if (cancelled) return;
        setFiles(summary);
        setPendingDocs(docs.reduce((sum, list) => sum + list.length, 0));
      } catch (err) {
        console.warn('SyncStatusBar: could not read the local status', err);
      }
    };

    void poll();
    const interval = setInterval(poll, STATUS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [vault, did, documentSync]);

  const runBackup = useCallback(async () => {
    const current = tokenRef.current;
    if (!current || backupState(did) !== 'ready') return null;
    const outcome = await backUp(did, current);
    setBackedUpAt(lastBackup(did)?.at ?? null);
    return outcome;
  }, [did]);

  useEffect(() => {
    if (!backups) return;
    const quietly = () => void runBackup().catch((err) => console.warn('backup failed, will try again later', err));
    const first = setTimeout(quietly, FIRST_BACKUP_MS);
    const interval = setInterval(quietly, BACKUP_INTERVAL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(interval);
    };
  }, [backups, runBackup]);

  async function act(step: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await step());
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const backUpNow = () =>
    act(async () => {
      const outcome = await runBackup();
      return outcome === 'saved' ? 'Backed up.' : outcome === 'empty' ? 'There are no notes or boards to back up yet.' : 'The backup is already up to date.';
    });

  const restoreNow = () =>
    act(async () => {
      const current = tokenRef.current;
      if (!current) throw new Error('Sign in again to restore.');
      // Boards point at files, so the files come first.
      await restoreFromBackend(vault, did, current);
      const res = await restoreBackup(did, current);
      if (res.backups === 0) return res.unreadable ? 'The backup was made with a different recovery key.' : 'No backup was found.';
      return `Restored ${plural(res.restored, 'item')}${res.removed ? `, removed ${res.removed}` : ''}. Reopen the screen to see them.`;
    });

  const fileText = files.waiting ? `${plural(files.waiting, 'file')} waiting to upload` : 'files uploaded';
  // With backup switched off there is nothing to report, so nothing is shown.
  const backupText = !backups
    ? ''
    : state === 'no-encryption'
      ? ''
      : state === 'locked'
        ? 'Notes and boards: unlock the Vault to back them up'
        : backedUpAt
          ? `Notes and boards: backed up ${new Date(backedUpAt).toLocaleString()}`
          : 'Notes and boards: not backed up yet';
  const attention = files.waiting > 0 || pendingDocs > 0;
  // Nothing waiting, nothing to say: no strip. It appears only when there is something to know or to do.
  const quiet = !documentSync && !attention && !files.tooLarge && !backups && !message;

  return (
    <div
      hidden={quiet}
      data-testid="sync-status-bar"
      style={{
        display: quiet ? 'none' : 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 10,
        padding: '4px 16px',
        fontSize: 11,
        fontFamily: 'monospace',
        color: 'var(--text-muted)',
        borderBottom: '1px solid var(--oli-border)',
        background: 'var(--oli-surface)',
      }}
    >
      <span data-testid="sync-dot" style={{ color: attention ? '#b3261e' : '#2f7a4f' }}>●</span>
      <span data-testid="sync-pending-count">
        {documentSync ? (pendingDocs > 0 ? `${pendingDocs} pending` : 'all synced') : fileText}
      </span>
      {files.tooLarge > 0 && <span data-testid="sync-too-large">· {plural(files.tooLarge, 'file')} too large to upload (this device only)</span>}
      {!documentSync && backupText && <span data-testid="backup-status">· {backupText}</span>}
      {backups && state === 'ready' && (
        <>
          <button className="oli-btn oli-btn-sm" onClick={() => void backUpNow()} disabled={busy} data-testid="backup-now">Back up now</button>
          <button className="oli-btn oli-btn-sm" onClick={() => void restoreNow()} disabled={busy} data-testid="backup-restore">Restore</button>
        </>
      )}
      {message && <span role="status" data-testid="backup-message">{message}</span>}
    </div>
  );
}
