/**
 * file-sharing.ts
 * ───────────────
 * Sharing a file from my vault (backend: vault/file_sharing.ex):
 *
 *   to Commons   shareFileToCommons(fileId)       the same bytes become visible to every PRZMA user
 *   to a circle  shareFileToCircle(fileId, …)     posted in the circle with the file attached
 *   by a link    createFileShareLink(fileId, …)   /share/{token}; opens only for signed-in PRZMA users, in the
 *                                                 link's audience; the token is shown ONCE (only a prefix is kept)
 *
 * Files in the "personal" space can never be shared. The backend names a file by ITS file id, which is the local
 * record's id unless the same content was already there, so the id is looked up by content.
 */
import { callOperation } from './gql';
import { listRemoteFiles } from './vault-sync';
import type { FileShareLink, SharedFile } from './operations.generated';

export type { FileShareLink, SharedFile };

export type LinkAudience = 'przma_users' | 'circle' | 'user';

const notNull = <T>(v: T | null | undefined): v is T => v != null;

/** The backend's id of the file that holds these bytes in my private space, or null when it is not uploaded yet. */
export async function serverFileId(serverCas: string | null | undefined, token: string): Promise<string | null> {
  if (!serverCas) return null;
  const mine = await listRemoteFiles('core', token);
  return mine.find((f) => f.contentCas === serverCas)?.id ?? null;
}

export interface ShareToCommonsResult {
  /** True when the file was already in Commons (nothing was added). */
  alreadyThere: boolean;
}

export async function shareToCommons(fileId: string, token: string): Promise<ShareToCommonsResult> {
  const res = await callOperation('shareFileToCommons', { fileId }, token);
  if (!res) throw new Error('shareFileToCommons returned nothing');
  return { alreadyThere: res.duplicate === true };
}

export async function shareToCircle(fileId: string, circleId: string, caption: string, token: string): Promise<void> {
  const note = caption.trim();
  const res = await callOperation('shareFileToCircle', { fileId, circleId, ...(note ? { caption: note } : {}) }, token);
  if (!res) throw new Error('shareFileToCircle returned nothing');
}

export interface LinkOptions {
  audience: LinkAudience;
  /** The circle's id (audience "circle") or the person's DID (audience "user"). */
  audienceRef?: string;
  expiresInHours?: number;
  maxDownloads?: number;
}

export async function createShareLink(fileId: string, opts: LinkOptions, token: string): Promise<FileShareLink> {
  if (opts.audience !== 'przma_users' && !opts.audienceRef) throw new Error(opts.audience === 'circle' ? 'choose a circle' : 'enter a username');
  const made = await callOperation(
    'createFileShareLink',
    {
      fileId,
      audience: opts.audience,
      ...(opts.audienceRef ? { audienceRef: opts.audienceRef } : {}),
      ...(opts.expiresInHours ? { expiresInHours: Math.round(opts.expiresInHours) } : {}),
      ...(opts.maxDownloads ? { maxDownloads: Math.round(opts.maxDownloads) } : {}),
    },
    token
  );
  if (!made) throw new Error('createFileShareLink returned nothing');
  return made;
}

export async function listShareLinks(token: string): Promise<FileShareLink[]> {
  return ((await callOperation('myFileShareLinks', {}, token)) ?? []).filter(notNull);
}

export async function revokeShareLink(id: number, token: string): Promise<void> {
  await callOperation('revokeFileShareLink', { id }, token);
}

/** The address to give people: this site's /share/{token} (the backend's own `url` depends on its settings). */
export function shareUrl(link: Pick<FileShareLink, 'token' | 'url'>, origin = typeof window === 'undefined' ? '' : window.location.origin): string {
  return link.token ? `${origin}/share/${link.token}` : (link.url ?? '');
}

/** What the link's page shows before downloading. Needs a signed-in user inside the link's audience. */
export async function getSharedFile(shareToken: string, token: string): Promise<SharedFile> {
  const file = await callOperation('sharedFile', { token: shareToken }, token);
  if (!file) throw new Error('This link is not valid any more.');
  return file;
}

export const SHARED_DOWNLOAD_ROUTE = '/api/shared-download';

/** The file behind a share link, downloaded through this app's own route (no storage address reaches the browser). */
export async function downloadSharedFile(shareToken: string, token: string): Promise<Blob> {
  const res = await fetch(`${SHARED_DOWNLOAD_ROUTE}?token=${encodeURIComponent(shareToken)}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? (res.status === 401 ? 'Please sign in again.' : 'The file could not be downloaded. The link may have expired or reached its download limit.'));
  }
  return res.blob();
}
