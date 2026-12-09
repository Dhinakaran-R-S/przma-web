/**
 * The conversation the person is looking at right now (or none). A message that arrives in it is read at once, so it must not
 * raise the unread badge, not even for a moment. Only counts while the tab is in front.
 */
let active: string | null = null;

export function setActiveThread(threadKey: string | null): void {
  active = threadKey || null;
}

/** True when `threadKey` is the open conversation and this tab is visible. */
export function isBeingRead(threadKey: string | null | undefined): boolean {
  if (!threadKey || threadKey !== active) return false;
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

export const isTabVisible = (): boolean => typeof document === 'undefined' || document.visibilityState === 'visible';
