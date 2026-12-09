/**
 * chat-extra.ts
 * ─────────────
 * Reactions, pins, keep-history, privacy, plan limits, devices and presence:
 * the chat operations in chat_extra_types.ex, chat_sync_types.ex and
 * presence_types.ex.
 */
import { callOperation } from './gql';
import type { ChatDevice, ChatLimits, ChatPrivacy, Thread, UserPresence } from './operations.generated';
import type { PresenceInfo } from './chat-channel';

export type { ChatDevice, ChatLimits, ChatPrivacy };

const notNull = <T>(v: T | null | undefined): v is T => v != null;

export const REACTION_EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;

export async function reactToMessage(threadKey: string, id: string, emoji: string | null, token: string): Promise<void> {
  if (emoji) await callOperation('reactToMessage', { threadKey, id, emoji }, token);
  else await callOperation('removeReaction', { threadKey, id }, token);
}

export async function setChatPinned(threadKey: string, pinned: boolean, token: string): Promise<Thread | null> {
  return (await callOperation(pinned ? 'pinChat' : 'unpinChat', { threadKey }, token)) ?? null;
}

/** Direct chats only; both people see the pin. Circles use pinMessage. */
export async function setMessagePinned(threadKey: string, id: string, pinned: boolean, token: string): Promise<Thread | null> {
  return (await callOperation(pinned ? 'pinChatMessage' : 'unpinChatMessage', { threadKey, id }, token)) ?? null;
}

export async function setKeepHistory(threadKey: string, keep: boolean, token: string): Promise<void> {
  await callOperation('setChatHistory', { threadKey, keep }, token);
}

export async function getChatPrivacy(token: string): Promise<ChatPrivacy | null> {
  return (await callOperation('myChatPrivacy', {}, token)) ?? null;
}

export async function setChatPrivacy(
  changes: { lastSeen?: string; online?: string; readReceipts?: boolean },
  token: string
): Promise<ChatPrivacy | null> {
  return (await callOperation('setChatPrivacy', changes, token)) ?? null;
}

export async function getChatLimits(token: string): Promise<ChatLimits | null> {
  return (await callOperation('chatLimits', {}, token)) ?? null;
}

export async function listDevices(token: string): Promise<ChatDevice[]> {
  return ((await callOperation('myDevices', {}, token)) ?? []).filter(notNull);
}

export async function registerWebDevice(deviceId: string, name: string, token: string): Promise<void> {
  await callOperation('registerDevice', { deviceId, platform: 'web', name }, token);
}

export async function removeDevice(deviceId: string, token: string): Promise<void> {
  await callOperation('removeDevice', { deviceId }, token);
}

export async function setDirectTyping(toDid: string, typing: boolean, token: string): Promise<void> {
  await callOperation('setTyping', { toDid, typing }, token);
}

/** At most 50 people per call. */
export async function getPresenceMany(dids: string[], token: string): Promise<PresenceInfo[]> {
  const rows = ((await callOperation('presence', { dids }, token)) ?? []).filter(notNull) as UserPresence[];
  return rows.map((row) => ({
    did: row.did ?? '',
    online: row.online === true,
    visible: row.visible !== false,
    lastSeenAt: row.lastSeenAt ?? null,
  }));
}

/** "online", "last seen …" or nothing at all when the person does not share it. */
export function presenceLabel(p: PresenceInfo | null, now = new Date()): string {
  if (!p || !p.visible) return '';
  if (p.online) return 'online';
  if (!p.lastSeenAt) return '';
  const seen = new Date(p.lastSeenAt);
  if (Number.isNaN(seen.getTime())) return '';
  const time = seen.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return seen.toDateString() === now.toDateString() ? `last seen ${time}` : `last seen ${seen.toLocaleDateString()} ${time}`;
}
