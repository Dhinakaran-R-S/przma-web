/**
 * The Activity screen's one feed, built from two sources:
 *
 *   device   what YOU did in this browser (the local activity log)
 *   account  what OTHERS did that involves you (the backend's notifications)
 *
 * The backend keeps no history of your own actions, so the two are different in
 * kind and every line says which it is.
 */
import type { IconName } from '@/components/app-shell/Icon';
import type { ActivityEntry } from './pzdb/activity-log';
import type { Activity } from './backend/operations.generated';

export type FeedSource = 'device' | 'account';

export interface FeedItem {
  key: string;
  source: FeedSource;
  /** Milliseconds since the epoch. */
  at: number;
  text: string;
  icon: IconName;
}

const VERB_ICON: Record<ActivityEntry['type'], IconName> = {
  Share: 'share',
  Create: 'plus',
  Update: 'refresh',
  Delete: 'trash',
  Upload: 'upload',
  Send: 'send',
  Join: 'users',
  Leave: 'logout',
};

const CATEGORY_ICON: Record<string, IconName> = { follow: 'user', circle: 'users', message: 'comments', circle_message: 'comments', file: 'paperclip', calendar: 'calendar' };

export function fromDevice(entries: ActivityEntry[]): FeedItem[] {
  return entries.map((e) => ({
    key: `device:${e.id}`,
    source: 'device',
    at: e.createdAt ? Date.parse(e.createdAt) || 0 : 0,
    text: e.summary || `${e.type} ${e.objectType}`.trim(),
    icon: VERB_ICON[e.type] ?? 'clock',
  }));
}

export function fromAccount(rows: Activity[]): FeedItem[] {
  return rows
    .filter((n) => !!n.id)
    .map((n) => ({
      key: `account:${n.id}`,
      source: 'account',
      at: n.sentAt ? Math.floor(n.sentAt / 1000) : 0, // the backend counts microseconds
      text: n.text || n.content || n.activityType || 'Notification',
      icon: CATEGORY_ICON[n.category ?? ''] ?? 'bell',
    }));
}

/** Both sources, newest first. */
export function buildFeed(device: ActivityEntry[], account: Activity[]): FeedItem[] {
  return [...fromDevice(device), ...fromAccount(account)].sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

export function dayLabel(at: number, now = Date.now()): string {
  if (!at) return 'Earlier';
  const startOf = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((startOf(now) - startOf(at)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(at).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

/** Consecutive items grouped under their day, keeping the order. */
export function groupByDay(items: FeedItem[], now = Date.now()): { day: string; items: FeedItem[] }[] {
  const groups: { day: string; items: FeedItem[] }[] = [];
  for (const item of items) {
    const day = dayLabel(item.at, now);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}
