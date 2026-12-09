/** Applies live events to a list of messages already on screen. */
import type { Activity } from './operations.generated';
import type { TickStatus } from './chat-channel';

const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

/**
 * A receipt covers every message I sent up to `upToId` (ids sort by time).
 * A tick only ever moves forward, and a status that is not a tick
 * (partial, failed, deleted) is left alone.
 */
export function applyReceipt(messages: Activity[], status: TickStatus, upToId: string): Activity[] {
  return messages.map((m) => {
    if (m.direction !== 'out' || !m.id || m.id > upToId) return m;
    const current = RANK[m.status ?? 'sent'];
    return current && current < RANK[status] ? { ...m, status } : m;
  });
}

/** One reaction per person: a new emoji replaces the old one, null removes it. */
export function applyReaction(messages: Activity[], id: string, did: string, emoji: string | null, at = Date.now() * 1000): Activity[] {
  return messages.map((m) => {
    if (m.id !== id) return m;
    const others = (m.reactions ?? []).filter((r) => r && r.did !== did);
    return { ...m, reactions: emoji ? [...others, { did, emoji, at }] : others };
  });
}

/**
 * A fresh page from the server is the truth for the messages it contains:
 * unlike a plain merge it brings ticks and reactions up to date.
 */
export function refreshFrom(messages: Activity[], page: Activity[]): Activity[] {
  const byId = new Map(page.map((m) => [m.id, m]));
  return messages.map((m) => byId.get(m.id) ?? m);
}
