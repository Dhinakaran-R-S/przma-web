/**
 * chat.ts
 * ───────
 * Direct messages and the chat list, over the backend's GraphQL API.
 *
 * What the backend's schema says (lib/przma_web/graphql/types/chat_types.ex):
 *  - `threads` is the chat list, most recent first. A thread's `threadKey` is
 *    the other person's key, `c_<circleId>` for a circle, or `sys` for system
 *    notices; `kind` is dm | circle | system.
 *  - Messages ("activities") carry an `id` that sorts by time, and `sentAt` in
 *    MICROseconds since the epoch. Lists come back NEWEST first and are paged
 *    with `before` = an id and `limit`.
 *  - `direction` is "in" (received) or "out" (sent by me).
 */
import { callOperation } from './gql';
import { unreadChanged } from './unread-events';
import { FileTooLargeError } from './vault-sync';
import type { Activity, Thread } from './operations.generated';

export type { Activity, Thread };

export const PAGE_SIZE = 50;

/** Thread key the backend uses for a circle's conversation. */
export const circleThreadKey = (circleId: string): string => `c_${circleId}`;

const notNull = <T>(v: T | null | undefined): v is T => v != null;

/** The chat list; with `label`, only direct chats with people I labelled so (family, friend, ...). */
export async function listThreads(token: string, label?: string): Promise<Thread[]> {
  const rows = await callOperation('threads', label ? { label } : {}, token);
  return (rows ?? []).filter(notNull);
}

/** Sent and received messages with one person, newest first. */
export async function loadConversation(
  withDid: string,
  token: string,
  opts: { before?: string; limit?: number } = {}
): Promise<Activity[]> {
  const rows = await callOperation(
    'conversation',
    { withDid, limit: opts.limit ?? PAGE_SIZE, ...(opts.before ? { before: opts.before } : {}) },
    token
  );
  return (rows ?? []).filter(notNull);
}

/** Received items of one thread (used for the system thread). Newest first. */
export async function loadInbox(
  threadKey: string,
  token: string,
  opts: { before?: string; limit?: number } = {}
): Promise<Activity[]> {
  const rows = await callOperation(
    'inbox',
    { threadKey, limit: opts.limit ?? PAGE_SIZE, ...(opts.before ? { before: opts.before } : {}) },
    token
  );
  return (rows ?? []).filter(notNull);
}

const unsent = new Map<string, string>();

/**
 * The backend recognises a repeated clientId and returns the first message
 * instead of sending a second copy. So the same id is used again when the
 * person retries something that failed, and a new one once it has gone.
 */
export async function withClientId<T>(what: string, send: (clientId: string) => Promise<T>): Promise<T> {
  const clientId = unsent.get(what) ?? globalThis.crypto?.randomUUID?.() ?? `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  unsent.set(what, clientId);
  const result = await send(clientId);
  unsent.delete(what);
  return result;
}

export async function sendDirectMessage(toDid: string, content: string, token: string): Promise<Activity> {
  const text = content.trim();
  if (!text) throw new Error('message is empty');
  return withClientId(`${toDid}\n${text}`, async (clientId) => {
    const sent = await callOperation('sendMessage', { toDid, content: text, clientId }, token);
    if (!sent) throw new Error('sendMessage returned nothing');
    return sent;
  });
}

export async function markThreadRead(threadKey: string, token: string): Promise<Thread | null> {
  const thread = (await callOperation('markThreadRead', { threadKey }, token)) ?? null;
  unreadChanged();
  return thread;
}

/** The most this browser will send in one go, whatever the plan allows: it passes through memory. */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

/** Every plan allows at least this much, so smaller files are sent without asking for the limits. */
export const ALWAYS_ALLOWED_BYTES = 7_500_000;

/** The plan's limit for this kind of file (chatLimits), or null when it cannot be read. */
async function planLimit(file: File, token: string): Promise<number | null> {
  try {
    const limits = await callOperation('chatLimits', {}, token);
    const kind = file.type.split('/')[0];
    const mb = kind === 'image' ? limits?.imageMb : kind === 'audio' ? limits?.audioMb : kind === 'video' ? limits?.videoMb : limits?.documentMb;
    return mb ? Math.min(mb * 1024 * 1024, MAX_ATTACHMENT_BYTES) : null;
  } catch {
    return null;
  }
}

/**
 * Uploads a file for sending in a message and returns the backend's name for it.
 * Small files go straight up; larger ones are checked against the plan first,
 * so a refusal comes before the upload and not after it.
 */
export async function uploadAttachment(file: File, token: string): Promise<string> {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('that file is too large: this browser sends at most 100 MB');
  if (file.size > ALWAYS_ALLOWED_BYTES) {
    const limit = await planLimit(file, token);
    if (limit === null) throw new FileTooLargeError(file.size, ALWAYS_ALLOWED_BYTES);
    if (file.size > limit) {
      throw new Error(`that file is too large: your plan allows ${Math.floor(limit / (1024 * 1024))} MB for this kind of file`);
    }
  }
  const uploaded = await callOperation('uploadBlob', { file, space: 'private' }, token);
  if (!uploaded?.contentCas) throw new Error('the upload returned no file id');
  return uploaded.contentCas;
}

/** Sends a file to one person, with an optional caption. */
export async function sendDirectFile(
  toDid: string,
  file: File,
  token: string,
  caption = '',
  /** A voice note: its length in milliseconds. */
  voice?: { durationMs: number }
): Promise<Activity> {
  const objectCas = await uploadAttachment(file, token);
  return withClientId(`${toDid}\n${objectCas}\n${caption.trim()}`, async (clientId) => {
    const sent = await callOperation(
      'sendMessage',
      {
        toDid,
        objectCas,
        objectName: file.name,
        objectMime: file.type || 'application/octet-stream',
        clientId,
        ...(caption.trim() ? { content: caption.trim() } : {}),
        ...(voice ? { voice: true, durationMs: Math.round(voice.durationMs) } : {}),
      },
      token
    );
    if (!sent) throw new Error('sendMessage returned nothing');
    return sent;
  });
}

/** Sends a person's contact card to someone. */
export async function shareContact(toDid: string, contactDid: string, token: string): Promise<Activity> {
  const sent = await callOperation('shareContact', { toDid, contactDid }, token);
  if (!sent) throw new Error('shareContact returned nothing');
  return sent;
}

/** Sends a copy of one message to a person or to a circle. */
export async function forwardMessage(threadKey: string, msgId: string, to: { toDid: string } | { circleId: string }, token: string): Promise<Activity> {
  const sent = await callOperation('forwardMessage', { threadKey, msgId, ...to }, token).catch((err) => {
    // A file can only be forwarded from my own vault.
    if (/not_found|forbidden|blob|cas/i.test(err instanceof Error ? err.message : '')) throw new Error('This could not be forwarded. For a file, use “Save file” first, then forward it.');
    throw err;
  });
  if (!sent) throw new Error('forwardMessage returned nothing');
  return sent;
}

/** Runs one send for each target; one failing does not stop the others. */
export async function sendToEach<T>(targets: string[], send: (target: string) => Promise<T>): Promise<{ done: T[]; failed: { target: string; reason: string }[] }> {
  const done: T[] = [];
  const failed: { target: string; reason: string }[] = [];
  for (const target of targets) {
    try {
      done.push(await send(target));
    } catch (err) {
      failed.push({ target, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { done, failed };
}

/** "Forwarded to 3." plus a line for each one that did not get it; nothing to say (null) when all went through quietly. */
export function sendSummary(verb: string, count: number, failed: { target: string; reason: string }[], nameOf: (target: string) => string): string | null {
  if (failed.length === 0) return null;
  return [`${verb} to ${count}.`, ...failed.map((f) => `Not sent to ${nameOf(f.target)}: ${f.reason}`)].join('\n');
}

/** Marks every chat as read. */
export async function markAllRead(token: string): Promise<boolean> {
  const done = (await callOperation('markAllRead', {}, token)) ?? false;
  unreadChanged();
  return done;
}

/** Total unread across chats and notifications — the app badge. */
export async function totalUnread(token: string): Promise<number> {
  return (await callOperation('unreadCount', {}, token)) ?? 0;
}

/**
 * Deletes a message. `forEveryone` removes it for the other side too — the
 * backend allows that to the sender (and to a circle's owner/admin).
 */
export async function deleteMessage(threadKey: string, id: string, token: string, forEveryone = false): Promise<void> {
  await callOperation('deleteMessage', { threadKey, id, ...(forEveryone ? { forEveryone: true } : {}) }, token);
}

/** Silences a chat; with `minutes` it un-mutes itself later, without it stays muted. */
export async function muteThread(threadKey: string, token: string, minutes?: number): Promise<Thread | null> {
  return (await callOperation('muteThread', { threadKey, ...(minutes ? { minutes } : {}) }, token)) ?? null;
}

export async function unmuteThread(threadKey: string, token: string): Promise<Thread | null> {
  return (await callOperation('unmuteThread', { threadKey }, token)) ?? null;
}

/** Keeps a message's attached file in the person's vault. Returns the new vault file's id. */
export async function saveMessageToVault(threadKey: string, id: string, token: string): Promise<string | null> {
  const saved = await callOperation('saveMessageToVault', { threadKey, id }, token);
  return saved?.fileId ?? null;
}

// ── helpers shared by the chat and circle screens ───────────────────────

/** Oldest first, which is how a conversation reads. Duplicates by id are dropped. */
export function toChronological(messages: Activity[]): Activity[] {
  const byId = new Map<string, Activity>();
  for (const m of messages) if (m.id) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => {
    const t = (a.sentAt ?? 0) - (b.sentAt ?? 0);
    return t !== 0 ? t : String(a.id).localeCompare(String(b.id));
  });
}

/** Adds newly arrived messages to a chronological list without duplicating any. */
export function mergeMessages(existing: Activity[], incoming: Activity[]): Activity[] {
  return toChronological([...existing, ...incoming]);
}

/** `sentAt` is microseconds since the epoch. */
export function sentAtToDate(sentAt: number | null | undefined): Date | null {
  return sentAt == null ? null : new Date(sentAt / 1000);
}

/** What to show for a message: its text, else the attached file's name. */
export function messageText(m: Activity): string {
  return m.content || m.text || m.objectName || '';
}

/**
 * Turns what a person typed into a DID. A full DID is kept; a bare username
 * becomes `did:przma:<username>` (the form this backend uses). Anything with
 * spaces or odd characters is rejected rather than sent.
 */
export function normalizeDid(input: string): string | null {
  const v = input.trim();
  if (!v) return null;
  if (v.startsWith('did:')) return /^did:[A-Za-z0-9:._-]{1,200}$/.test(v) ? v : null;
  return /^[A-Za-z0-9._-]{1,64}$/.test(v) ? `did:przma:${v}` : null;
}

/** A short label for a thread in the list. */
export function threadTitle(t: Thread): string {
  return t.title || t.peerName || t.peerDid?.replace(/^did:przma:/, '') || (t.kind === 'system' ? 'Notifications' : t.threadKey) || 'Conversation';
}
