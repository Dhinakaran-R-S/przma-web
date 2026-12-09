/** Told whenever this app marks something read, so the unread badge can catch up. */
export const UNREAD_CHANGED_EVENT = 'przma:unread-changed';

export function unreadChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(UNREAD_CHANGED_EVENT));
}
