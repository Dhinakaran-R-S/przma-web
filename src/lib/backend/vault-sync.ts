/**
 * vault-sync.ts
 * ──────────────
 * Moves vault file bytes to and from the backend over its GraphQL API, which
 * replaces the old REST paths (/api/v1/files/sync/blob …) that this backend
 * does not have:
 *
 *   upload    uploadBlob (multipart)  → bytes into S3, server returns its hash
 *             syncFileRecord          → the file's index row
 *   download  blobDownloadUrl         → short-lived presigned S3 URL
 *   list      files                   → the user's index rows
 *
 * TWO THINGS THE CALLER MUST KNOW
 *
 * 1. The two sides hash differently. This app's local content store addresses
 *    blobs by BLAKE3; the backend addresses them by SHA-256. They are two
 *    names for the same bytes, so the server's hash is kept on the local
 *    record (`serverCas`) and used for every later download. The BLAKE3 of
 *    downloaded bytes is still verified locally by the content store.
 *
 * 2. Size limit. The backend accepts large multipart bodies (endpoint.ex), but
 *    reads each upload into memory and has no chunked or resumable upload, and
 *    this app's proxy stops at 110 MB (next.config.mjs). So uploads stop at
 *    100 MB, refused here with a clear message.
 *
 * Downloads go through this app's own /api/blob-download route, not straight
 * to S3: the route asks the backend for the presigned URL and streams the
 * bytes back, so the bucket needs no CORS rules and the browser never sees
 * (or needs permission to contact) the storage host.
 */
import { callOperation } from './gql';
import type { FileMetadata } from './operations.generated';

/** The largest content sent in one upload. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** The largest FILE that can be uploaded: encryption adds a little to what is sent. */
export const MAX_FILE_BYTES = MAX_UPLOAD_BYTES - 1024 * 1024;
export const fitsUpload = (sizeBytes: number): boolean => sizeBytes <= MAX_FILE_BYTES;

export const BLOB_DOWNLOAD_ROUTE = '/api/blob-download';

export type VaultSpace = 'core' | 'commons' | 'circle';

export class UnsupportedSpaceError extends Error {
  constructor(space: string) {
    super(`vault space "${space}" has no storage space on the backend yet`);
    this.name = 'UnsupportedSpaceError';
  }
}

export class FileTooLargeError extends Error {
  constructor(public sizeBytes: number, limit: number = MAX_UPLOAD_BYTES) {
    super(`file is ${sizeBytes} bytes; at most ${limit} bytes can be uploaded here (there is no chunked upload)`);
    this.name = 'FileTooLargeError';
  }
}

/** The backend's names for the spaces: private (owner only) and public (shareable). */
export function serverSpaceFor(space: VaultSpace): 'private' | 'public' {
  if (space === 'core') return 'private';
  if (space === 'commons') return 'public';
  throw new UnsupportedSpaceError(space);
}

export function isSyncableSpace(space: VaultSpace): boolean {
  return space === 'core' || space === 'commons';
}

// ── auth ────────────────────────────────────────────────────────────────
// Downloads happen deep inside the vault layer, which has no session of its
// own; the screen that owns the session registers a getter once.
let tokenGetter: (() => string | undefined) | null = null;

export function configureBackendAuth(getToken: (() => string | undefined) | null): void {
  tokenGetter = getToken;
}

function requireToken(explicit?: string): string {
  const token = explicit ?? tokenGetter?.();
  if (!token) throw new Error('not signed in: no access token available for the backend');
  return token;
}

// ── upload ──────────────────────────────────────────────────────────────

export interface PushResult {
  /** The backend's SHA-256 name for these bytes. */
  serverCas: string;
  fileId: string | null;
  /** The platform index's answer for this file: "catalogued", "skipped" or "failed: …". */
  commons: string | null;
}

export interface PushMeta {
  name: string;
  mimeType: string;
  space: VaultSpace;
  /** The local record id, so the backend's index row shares it. */
  fileId?: string;
  token?: string;
}

export async function pushBlob(blob: Blob, meta: PushMeta): Promise<PushResult> {
  const space = serverSpaceFor(meta.space);
  if (blob.size > MAX_UPLOAD_BYTES) throw new FileTooLargeError(blob.size);
  const token = requireToken(meta.token);

  const file = blob instanceof File ? blob : new File([blob], meta.name, { type: meta.mimeType });
  const uploaded = await callOperation('uploadBlob', { file, space }, token);
  const serverCas = uploaded?.contentCas;
  if (!serverCas) throw new Error('uploadBlob returned no content hash');

  const record = await callOperation(
    'syncFileRecord',
    {
      input: {
        contentCas: serverCas,
        filename: meta.name,
        contentType: meta.mimeType,
        sizeBytes: blob.size,
        space,
        ...(meta.fileId ? { fileId: meta.fileId } : {}),
      },
    },
    token
  );
  return { serverCas, fileId: record?.fileId ?? null, commons: record?.commons ?? null };
}

// ── download ────────────────────────────────────────────────────────────

export interface PullOptions {
  space: VaultSpace;
  /** Owner of the bytes, when it is not the signed-in user. */
  ownerDid?: string;
  token?: string;
}

/** Streams a blob from the backend. Caller owns the Response body. */
export async function pullBlob(serverCas: string, opts: PullOptions): Promise<Response> {
  const space = serverSpaceFor(opts.space);
  const token = requireToken(opts.token);
  const qs = new URLSearchParams({ hash: serverCas, space });
  if (opts.ownerDid) qs.set('ownerDid', opts.ownerDid);

  const res = await fetch(`${BLOB_DOWNLOAD_ROUTE}?${qs}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) throw new Error(`pullBlob: no blob "${serverCas}" on the backend (HTTP 404)`);
  if (!res.ok || !res.body) throw new Error(`pullBlob: HTTP ${res.status}`);
  return res;
}

// ── listing ─────────────────────────────────────────────────────────────

/** My files in a space, or (with `ownerDid`) another person's, if the backend lets me. */
export async function listRemoteFiles(space: VaultSpace, token?: string, ownerDid?: string): Promise<FileMetadata[]> {
  const rows = await callOperation('files', { space: serverSpaceFor(space), ...(ownerDid ? { ownerDid } : {}) }, requireToken(token));
  return distinctFiles((rows ?? []).filter((r): r is FileMetadata => r != null));
}

/**
 * One row per file. The backend adds a new index row every time the same file is sent without an id,
 * so the same name + content can be listed several times; only the newest of them is kept.
 */
export function distinctFiles<T extends { name?: string | null; contentCas?: string | null; createdAt?: number | null; ownerDid?: string | null }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return [...rows]
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .filter((r) => {
      if (!r.contentCas) return true; // nothing to compare
      const key = `${r.ownerDid ?? ""}:${r.contentCas}`; // the same bytes are one file, whatever they were named
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
