'use client';

/**
 * The safety net under a live feed: while the websocket is NOT delivering, an open
 * chat is checked every few seconds, so messages still arrive on screen. It stops
 * as soon as the feed is live again.
 *
 * Returns true once a check has had to run, so the screen can say that it is not live.
 */
import { useEffect, useRef, useState } from 'react';

export const FALLBACK_POLL_MS = 8000;

export function useFallbackPoll(live: boolean | undefined, active: boolean, check: () => void): boolean {
  const [offline, setOffline] = useState(false);
  const checkRef = useRef(check);
  checkRef.current = check;

  useEffect(() => {
    // Only an explicit "not live" starts it.
    if (!active || live !== false) {
      setOffline(false);
      return;
    }
    const timer = setInterval(() => {
      setOffline(true);
      checkRef.current();
    }, FALLBACK_POLL_MS);
    return () => clearInterval(timer);
  }, [live, active]);

  return offline;
}
