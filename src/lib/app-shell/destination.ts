/**
 * Someone who opens an invite or share link while signed out is sent to sign in first; this remembers where they were going.
 * Only those links are remembered: every other sign-in starts at Home.
 */
const KEY = 'przma-destination';
const LINK = /^\/(join|share)\/[A-Za-z0-9_-]+$/;

export function rememberDestination(path: string): void {
  try {
    if (LINK.test(path)) sessionStorage.setItem(KEY, path);
  } catch {
    /* storage blocked: they land on Home and can open the link again */
  }
}

/** The remembered link, once. Anything that is not one of our own link paths is ignored. */
export function takeDestination(): string | null {
  try {
    const path = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return path && LINK.test(path) ? path : null;
  } catch {
    return null;
  }
}
