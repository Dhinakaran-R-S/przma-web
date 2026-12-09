/**
 * commons.ts
 * ──────────
 * Commons is the backend's `public` file space.
 *
 * What that means on the backend (vault/files.ex, since 2 Dec 2026):
 *  - publishing stores the file in the person's own public space; the shared
 *    index (przma_commons_cas.cas_catalogue) counts it, with its file type;
 *  - every signed-in user can LIST and DOWNLOAD every user's public files
 *    (`commonsFiles` is the feed of all of them; `files(ownerDid)` and
 *    `blobDownloadUrl(ownerDid)` work for one person's). Writes stay owner-only;
 *  - there is no operation to unpublish or delete.
 */
import { distinctFiles, listRemoteFiles, pullBlob, pushBlob } from './vault-sync';
import { myCatalogue } from './security';
import { contactLabel, listContacts, listFollowers, listFollowing, shortDid } from './people';
import { mapWithConcurrency } from '@/lib/pzdb/concurrency';
import { callOperation } from './gql';
import type { FileMetadata } from './operations.generated';

export type CommonsFile = FileMetadata;

/** Published files, newest first, one row per distinct name + content: mine, or another person's. */
export async function listPublished(token: string, ownerDid?: string): Promise<CommonsFile[]> {
  return distinctFiles(await listRemoteFiles('commons', token, ownerDid));
}

/** A fixed id for "this name with these bytes", so publishing the same file again replaces its row instead of adding one. */
async function publishedId(file: File): Promise<string | undefined> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const name = new TextEncoder().encode(`${file.name}\n`);
    const all = new Uint8Array(name.length + bytes.length);
    all.set(name);
    all.set(bytes, name.length);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
    return `pub_${[...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return undefined; // no hashing here: a random id is used, and the lists still show the file once
  }
}

export interface PublishResult {
  /** Set when the file is safe but the platform's public index could not be updated just now. */
  indexWarning: string | null;
  /** The backend already had this file in Commons and added nothing. */
  alreadyThere: boolean;
}

export async function publishFile(file: File, token: string): Promise<PublishResult> {
  if (file.size === 0) throw new Error('that file is empty');
  const { commons } = await pushBlob(file, {
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    space: 'commons',
    fileId: await publishedId(file),
    token,
  });
  return {
    alreadyThere: commons === 'duplicate',
    indexWarning: commons?.startsWith('failed')
      ? 'Published. The platform’s public index could not be updated just now; your file itself is stored safely.'
      : null,
  };
}

export async function fetchPublished(file: CommonsFile, token: string, ownerDid?: string): Promise<Blob> {
  if (!file.contentCas) throw new Error('this entry has no content to download');
  const res = await pullBlob(file.contentCas, { space: 'commons', token, ownerDid });
  return res.blob();
}

/**
 * Another person's public files are checked by the backend against a "grant". When it
 * says no, the person gets a sentence instead of a code.
 */
export function explainAccess(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/no_live_grant|verb_not_in_grant|not_implemented|forbidden|personal_space|HTTP 40[13]/i.test(text)) {
    return 'This person’s public files cannot be opened yet: sharing is not switched on in the backend. They are still stored safely.';
  }
  if (/not_found|no such|HTTP 404/i.test(text)) return 'No public files were found for that person.';
  return text;
}

// ── the platform's index of my files (cas_catalogue) ────────────────────

export interface CommonsSummary {
  publicCount: number;
  privateCount: number;
  businessCount: number;
  /** File types of the public files, most common first. */
  types: [string, number][];
  lastUpload: string | null;
}

/** My row of the platform's index, or null when I have none yet (or it cannot be read). */
export async function getCommonsSummary(token: string): Promise<CommonsSummary | null> {
  const row = await myCatalogue(token).catch(() => null);
  if (!row) return null;
  let context: { last_upload?: string; public_types?: Record<string, number> } = {};
  try {
    context = JSON.parse(row.context ?? '{}') ?? {};
  } catch {
    /* an unreadable summary only means no type list */
  }
  return {
    publicCount: row.publicCount ?? 0,
    privateCount: row.privateCount ?? 0,
    businessCount: row.businessCount ?? 0,
    types: Object.entries(context.public_types ?? {})
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1]),
    lastUpload: context.last_upload ?? null,
  };
}

// ── finding things in the list ──────────────────────────────────────────

export type Kind = 'Images' | 'Documents' | 'Audio' | 'Video' | 'Archives' | 'Other';

const DOCUMENT = /(pdf|msword|officedocument|opendocument|text\/|rtf|epub|csv|json|xml)/i;
const ARCHIVE = /(zip|rar|tar|gzip|7z|compressed)/i;

export function kindOf(file: { mimeType?: string | null; name?: string | null }): Kind {
  const mime = file.mimeType ?? '';
  const ext = (file.name ?? '').split('.').pop()?.toLowerCase() ?? '';
  if (mime.startsWith('image/') || /^(png|jpe?g|gif|webp|svg|heic|avif)$/.test(ext)) return 'Images';
  if (mime.startsWith('audio/') || /^(mp3|wav|m4a|ogg|flac|aac)$/.test(ext)) return 'Audio';
  if (mime.startsWith('video/') || /^(mp4|mov|webm|mkv|avi)$/.test(ext)) return 'Video';
  if (ARCHIVE.test(mime) || /^(zip|rar|tar|gz|7z)$/.test(ext)) return 'Archives';
  if (DOCUMENT.test(mime) || /^(pdf|docx?|xlsx?|pptx?|txt|md|rtf|csv|odt|ods)$/.test(ext)) return 'Documents';
  return 'Other';
}

export type SortBy = 'newest' | 'oldest' | 'name' | 'size';

/** A file together with whose it is (in the "all Commons" list). */
export type OwnedFile = CommonsFile & { ownerName?: string | null };

/** Search matches the file name or the person; `owner` narrows to one person. */
export function arrange<T extends OwnedFile>(files: T[], opts: { query: string; kind: Kind | 'All'; sort: SortBy; owner?: string }): T[] {
  const q = opts.query.trim().toLowerCase();
  const kept = files.filter(
    (f) =>
      (opts.kind === 'All' || kindOf(f) === opts.kind) &&
      (!opts.owner || f.ownerDid === opts.owner) &&
      (!q || (f.name ?? '').toLowerCase().includes(q) || (f.ownerName ?? '').toLowerCase().includes(q))
  );
  const by: Record<SortBy, (a: T, b: T) => number> = {
    newest: (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0),
    oldest: (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
    name: (a, b) => (a.name ?? '').localeCompare(b.name ?? ''),
    size: (a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0),
  };
  return [...kept].sort(by[opts.sort]);
}

// ── everyone's Commons ──────────────────────────────────────────────────
//
// The backend has no call that lists every user's public files, nor a directory
// of all users. So "all Commons" is built from the people the app can name
// (me, my contacts, people I follow, my followers, and anyone I look up) and one
// `files(space: public, ownerDid)` call per person. The backend still decides, per
// person, whether their files may be read.

export interface Person {
  did: string;
  name: string;
}

/** Everyone the app already knows about, without duplicates. */
export async function knownPeople(token: string): Promise<Person[]> {
  const [contacts, following, followers] = await Promise.allSettled([listContacts(token), listFollowing(token), listFollowers(token)]);
  const seen = new Map<string, string>();
  const add = (did: string | null | undefined, name: string) => {
    if (did && !seen.has(did)) seen.set(did, name);
  };
  if (contacts.status === 'fulfilled') contacts.value.forEach((c) => add(c.contactDid, contactLabel(c)));
  if (following.status === 'fulfilled') following.value.forEach((f) => add(f.targetDid, f.nickname || shortDid(f.targetDid)));
  if (followers.status === 'fulfilled') followers.value.forEach((f) => add(f.followerDid, shortDid(f.followerDid)));
  return [...seen].map(([did, name]) => ({ did, name }));
}

export interface PersonFiles {
  person: Person;
  files: OwnedFile[];
  /** ok = listed; refused = the backend does not allow it; error = something else went wrong. */
  state: 'ok' | 'refused' | 'error';
  reason?: string;
}

export const isRefusal = (err: unknown): boolean => explainAccess(err).startsWith('This person');

/** How many people are asked at once (the backend allows 120 file listings a minute). */
const AT_ONCE = 4;

export async function loadCommunity(token: string, people: Person[], onEach?: (done: PersonFiles) => void): Promise<PersonFiles[]> {
  return mapWithConcurrency(people, AT_ONCE, async (person) => {
    let result: PersonFiles;
    try {
      const rows = await listPublished(token, person.did);
      result = { person, state: 'ok', files: rows.map((f) => ({ ...f, ownerDid: person.did, ownerName: person.name })) };
    } catch (err) {
      result = { person, files: [], state: isRefusal(err) ? 'refused' : 'error', reason: explainAccess(err) };
    }
    onEach?.(result);
    return result;
  });
}

// ── the feed of everyone's public files ─────────────────────────────────

/** One page of the Commons feed was this many files. */
export const FEED_PAGE = 50;

export interface FeedPage {
  files: OwnedFile[];
  /** Pass this as `before` to get the next, older page; null when this was the last. */
  next: number | null;
}

/** Public files of all users, newest first (the backend's `commonsFiles`). */
export async function listCommonsFeed(token: string, before?: number): Promise<FeedPage> {
  const rows = ((await callOperation('commonsFiles', { limit: FEED_PAGE, ...(before ? { before } : {}) }, token)) ?? []).filter(
    (r): r is NonNullable<typeof r> => r != null
  );
  const files: OwnedFile[] = distinctFiles(rows).map((r) => ({
    id: r.id,
    name: r.name,
    mimeType: r.mimeType,
    sizeBytes: r.sizeBytes,
    contentCas: r.contentCas,
    createdAt: r.createdAt,
    space: 'public',
    ownerDid: r.ownerDid ?? undefined,
    ownerName: r.ownerName || shortDid(r.ownerDid),
  }));
  const oldest = files.reduce<number | null>((min, f) => (f.createdAt != null && (min == null || f.createdAt < min) ? f.createdAt : min), null);
  return { files, next: rows.length >= FEED_PAGE ? oldest : null };
}

/** Joins lists of files, once each (a person's files can come from the feed and from a lookup). */
export function mergeOwned(...lists: OwnedFile[][]): OwnedFile[] {
  const seen = new Map<string, OwnedFile>();
  for (const f of lists.flat()) {
    // One entry per owner and content: a file in both "mine" and the feed, or listed twice by the backend, shows once.
    const key = `${f.ownerDid ?? "me"}:${f.contentCas ?? f.id ?? f.name}`;
    if (!seen.has(key)) seen.set(key, f);
  }
  return [...seen.values()];
}
