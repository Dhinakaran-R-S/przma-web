/**
 * Writes one line into this device's activity log (see pzdb/activity-log.ts).
 *
 * Rules, because the log is stored in the clear in the browser:
 *  - never the text of a message;
 *  - never the name of an encrypted file (use `fileLabel`).
 * Logging is fire-and-forget: it can never make the action it describes fail.
 */
import { nameFor } from '@/lib/app-shell/names';
import { logActivitySafely, type ActivityVerb } from './pzdb/activity-log';
import { vaultNameFor } from './pzdb/vault-naming';

export function noteAction(did: string, type: ActivityVerb, summary: string, objectType: string, objectId = ''): void {
  try {
    logActivitySafely(vaultNameFor(did), { type, summary, objectType, objectId, actor: did });
  } catch (err) {
    console.warn('activity-log: could not record (non-fatal)', err);
  }
}

/** How a file is named in the log: not at all when it is encrypted. */
export function fileLabel(file: { name: string; isEncrypted?: boolean } | null | undefined): string {
  if (!file) return 'a file';
  return file.isEncrypted ? 'an encrypted file' : `"${file.name}"`;
}

export const personName = (did: string | null | undefined): string => (did ? nameFor(did) : 'someone');
