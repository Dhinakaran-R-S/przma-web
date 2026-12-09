'use client';

/**
 * The two numbers on the side menu, kept apart:
 *
 *   chats          unread messages in people's chats and circles   (the badge on Chats)
 *   notifications  unread notices about me: follows, circle invites and changes, calendar reminders  (the badge on Notifications)
 *
 * The backend files a notification as a message in its hidden "system" thread, so both come from one `threads` call.
 * It is read again when something arrives, when this app marks something read, when the person changes screen, and
 * once a minute as a fallback.
 */
import { useCallback, useEffect, useState } from 'react';
import { listThreads } from './chat';
import { useBackendSubscription } from './useBackendSubscription';
import { UNREAD_CHANGED_EVENT } from './unread-events';
import { isBeingRead } from './active-chat';

const FALLBACK_MS = 60_000;

export interface UnreadCounts {
  chats: number;
  notifications: number;
}

export function useUnreadCounts(token: string | null | undefined, screen: string): UnreadCounts {
  const [counts, setCounts] = useState<UnreadCounts>({ chats: 0, notifications: 0 });

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const threads = await listThreads(token);
      const unread = (t: { unreadCount?: number | null }) => t.unreadCount ?? 0;
      setCounts({
        chats: threads.filter((t) => t.kind !== 'system').reduce((n, t) => n + unread(t), 0),
        notifications: threads.filter((t) => t.kind === 'system').reduce((n, t) => n + unread(t), 0),
      });
    } catch (err) {
      console.warn('unread counts unavailable:', err); // a badge must never break a screen
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load, screen]);

  useEffect(() => {
    const again = () => void load();
    window.addEventListener(UNREAD_CHANGED_EVENT, again);
    const timer = setInterval(again, FALLBACK_MS);
    return () => {
      window.removeEventListener(UNREAD_CHANGED_EVENT, again);
      clearInterval(timer);
    };
  }, [load]);

  // A message in the conversation that is open and in front is read at once: no flash of "1 unread". Everything else counts.
  useBackendSubscription('notificationReceived', {}, (activity) => { if (!isBeingRead(activity?.threadKey)) void load(); }, token);

  return token ? counts : { chats: 0, notifications: 0 };
}
