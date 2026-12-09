/**
 * notifications.ts
 * ────────────────
 * Notifications (new follower, circle invites, join requests…) and the
 * switches that decide which kinds the person receives.
 *
 * Notifications are the same "activity" items chat uses, with a ready-to-show
 * `text` sentence. Categories on this backend: message | circle_message |
 * file | circle | follow.
 */
import { callOperation } from './gql';
import { unreadChanged } from './unread-events';
import type { Activity, NotificationSettings, NotificationSettingsInput } from './operations.generated';
import { PAGE_SIZE } from './chat';

export type { NotificationSettings, NotificationSettingsInput };

const notNull = <T>(v: T | null | undefined): v is T => v != null;

export async function listNotifications(
  token: string,
  opts: { category?: string; unreadOnly?: boolean; before?: string; limit?: number } = {}
): Promise<Activity[]> {
  const rows = await callOperation(
    'notifications',
    {
      limit: opts.limit ?? PAGE_SIZE,
      ...(opts.category ? { category: opts.category } : {}),
      ...(opts.unreadOnly ? { unreadOnly: true } : {}),
      ...(opts.before ? { before: opts.before } : {}),
    },
    token
  );
  return (rows ?? []).filter(notNull);
}

/** Marks every notification read; returns how many changed. */
export async function markNotificationsRead(token: string): Promise<number> {
  const marked = (await callOperation('markNotificationsRead', {}, token)) ?? 0;
  unreadChanged();
  return marked;
}

export async function getNotificationSettings(token: string): Promise<NotificationSettings> {
  return (await callOperation('notificationSettings', {}, token)) ?? {};
}

export async function updateNotificationSettings(
  change: NotificationSettingsInput,
  token: string
): Promise<NotificationSettings> {
  return (await callOperation('updateNotificationSettings', { input: change }, token)) ?? {};
}

/** The switches shown to the person, in order, with the field each one controls. */
export const NOTIFICATION_SWITCHES: { field: keyof NotificationSettingsInput; label: string; hint: string }[] = [
  { field: 'message', label: 'Direct messages', hint: 'When someone writes to you' },
  { field: 'circleMessage', label: 'Circle messages', hint: 'New messages in your circles' },
  { field: 'file', label: 'Files', hint: 'When someone sends you a file' },
  { field: 'circle', label: 'Circle activity', hint: 'Invites, join requests and role changes' },
  { field: 'follow', label: 'New followers', hint: 'When someone follows you' },
];
