/**
 * device-backup.ts
 * ────────────────
 * Notes and canvas boards live only in the browser: the backend has no document
 * sync. This keeps a copy of them as ONE FILE per browser in the person's
 * private Vault space, and can put them back.
 *
 *  - The file is encrypted with the vault key before it leaves. Without vault
 *    encryption, switched on and unlocked, nothing is uploaded.
 *  - It is a backup, not live sync: restoring is something the person asks for.
 *  - Restoring merges document by document; the newer `updatedAt` wins, and a
 *    newer deletion removes.
 *  - The backend cannot delete files, so each changed backup leaves the older
 *    content in server storage. It is only uploaded when something changed.
 */
import { listRemoteFiles, pullBlob, pushBlob } from '@/lib/backend/vault-sync';
import { deviceId } from '@/lib/backend/device-id';
import { deleteDocument, readLatestIncludingDeleted, writeDocument } from './pzdb-resolver';
import { getVaultKey, isEncryptionConfigured, isUnlocked, VaultLockedError } from './vault-lock';
import { decryptBytes, encryptBytes } from './vault-cipher';
import { vaultNameFor } from './vault-naming';

export const BACKUP_TABLES = ['notes', 'notes_body', 'canvas_items'] as const;

const PREFIX = 'przma-backup-';
const SUFFIX = '.pzbackup';
export const isBackupName = (name: string | null | undefined): boolean => !!name && name.startsWith(PREFIX) && name.endsWith(SUFFIX);

interface BackupDoc {
  id: string;
  deleted: boolean;
  body: Record<string, unknown>;
}

interface BackupFile {
  v: 1;
  madeAt: string;
  tables: Record<string, BackupDoc[]>;
}

export type BackupState = 'no-encryption' | 'locked' | 'ready';

export function backupState(did: string): BackupState {
  if (!isEncryptionConfigured(did)) return 'no-encryption';
  return isUnlocked(did) ? 'ready' : 'locked';
}

const stateKey = (vault: string) => `przma.backup.${vault}`;

export function lastBackup(did: string): { hash: string; at: string } | null {
  try {
    return JSON.parse(localStorage.getItem(stateKey(vaultNameFor(did))) ?? 'null');
  } catch {
    return null;
  }
}

async function collect(vault: string): Promise<BackupFile['tables']> {
  const tables: BackupFile['tables'] = {};
  for (const table of BACKUP_TABLES) {
    const rows = await readLatestIncludingDeleted(`pzdb://${vault}/${table}`);
    tables[table] = rows.map(({ id, deleted, body }) => ({ id, deleted, body })).sort((a, b) => a.id.localeCompare(b.id));
  }
  return tables;
}

async function sha256(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Uploads this browser's notes and boards if they changed since the last time. */
export async function backUp(did: string, token: string): Promise<'saved' | 'unchanged' | 'empty'> {
  const key = backupState(did) === 'ready' ? getVaultKey() : null;
  if (!key) throw new VaultLockedError();
  const vault = vaultNameFor(did);
  const tables = await collect(vault);
  if (Object.values(tables).every((docs) => docs.length === 0)) return 'empty';

  const hash = await sha256(JSON.stringify(tables));
  if (lastBackup(did)?.hash === hash) return 'unchanged';

  const file: BackupFile = { v: 1, madeAt: new Date().toISOString(), tables };
  const sealed = await encryptBytes(key, new TextEncoder().encode(JSON.stringify(file)));
  const id = `${PREFIX}${deviceId()}`;
  await pushBlob(new Blob([sealed as BlobPart], { type: 'application/octet-stream' }), {
    name: `${id}${SUFFIX}`,
    mimeType: 'application/octet-stream',
    space: 'core',
    fileId: id, // one row per browser: the next backup replaces it
    token,
  });
  localStorage.setItem(stateKey(vault), JSON.stringify({ hash, at: file.madeAt }));
  return 'saved';
}

async function backupRows(token?: string) {
  return (await listRemoteFiles('core', token)).filter((r) => isBackupName(r.name) && !!r.contentCas);
}

async function open(serverCas: string, key: Uint8Array, token?: string): Promise<BackupFile> {
  const res = await pullBlob(serverCas, { space: 'core', token });
  const plain = await decryptBytes(key, new Uint8Array(await res.arrayBuffer()));
  return JSON.parse(new TextDecoder().decode(plain)) as BackupFile;
}

/**
 * Does this key open the backups on the server? Used when the recovery code is
 * entered in a new browser. True when there is no backup, or none can be asked for.
 */
export async function canOpenBackup(key: Uint8Array, token?: string): Promise<boolean> {
  let rows: Awaited<ReturnType<typeof backupRows>>;
  try {
    rows = await backupRows(token);
  } catch {
    return true;
  }
  if (rows.length === 0) return true;
  for (const row of rows) {
    try {
      await open(row.contentCas!, key, token);
      return true;
    } catch {
      /* try the next one: an older browser may have used another key */
    }
  }
  return false;
}

const stamp = (body: Record<string, unknown>) => (typeof body.updatedAt === 'string' ? body.updatedAt : '');

export interface RestoreResult {
  backups: number;
  restored: number;
  removed: number;
  /** Backups this key could not open. */
  unreadable: number;
}

/** Merges every backup on the server into this browser. */
export async function restoreBackup(did: string, token: string): Promise<RestoreResult> {
  const key = backupState(did) === 'ready' ? getVaultKey() : null;
  if (!key) throw new VaultLockedError();
  const vault = vaultNameFor(did);
  const result: RestoreResult = { backups: 0, restored: 0, removed: 0, unreadable: 0 };

  for (const row of await backupRows(token)) {
    let file: BackupFile;
    try {
      file = await open(row.contentCas!, key, token);
    } catch (err) {
      console.warn('restoreBackup: one backup could not be opened', err);
      result.unreadable += 1;
      continue;
    }
    result.backups += 1;

    for (const table of BACKUP_TABLES) {
      const address = `pzdb://${vault}/${table}`;
      const local = new Map((await readLatestIncludingDeleted(address)).map((r) => [r.id, r]));
      for (const doc of file.tables[table] ?? []) {
        const mine = local.get(doc.id);
        if (mine && stamp(doc.body) <= stamp(mine.body)) continue;
        if (!doc.deleted) {
          await writeDocument(address, doc.id, doc.body, mine?.rev ?? null);
          result.restored += 1;
        } else if (mine && !mine.deleted) {
          await deleteDocument(address, doc.id, mine.rev);
          result.removed += 1;
        }
      }
    }
  }
  return result;
}
