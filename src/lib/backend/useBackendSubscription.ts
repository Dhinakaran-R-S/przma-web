'use client';

/**
 * useBackendSubscription
 * ──────────────────────
 * Subscribes a screen to one of the backend's live feeds (calendarUpdated,
 * circleEvent, notificationReceived) for as long as the screen is mounted.
 *
 * - It opens its own websocket and closes it on unmount or when the inputs change.
 * - The token is read through a ref each time the socket (re)connects, so a
 *   refreshed token is picked up without tearing the subscription down.
 * - A failure to connect is logged, never thrown: the screens still work from
 *   their normal loads, they just don't update by themselves.
 */
import { useEffect, useRef, useState } from 'react';
import { openLiveConnection } from './subscriptions';
import type { OperationResult, OperationVariables } from './operations.generated';

type LiveName = 'calendarUpdated' | 'circleEvent' | 'notificationReceived';

export function useBackendSubscription<K extends LiveName>(
  name: K,
  variables: OperationVariables[K],
  onData: (data: NonNullable<OperationResult[K]>) => void,
  token: string | null | undefined,
  enabled = true,
  /** Called whenever the feed becomes live, so the screen can fetch what it may have missed. */
  onReady?: () => void
): boolean {
  const [live, setLive] = useState(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const onDataRef = useRef(onData);
  onDataRef.current = onData;

  const variablesKey = JSON.stringify(variables);
  const active = enabled && !!token;

  useEffect(() => {
    setLive(false);
    if (!active) return;
    let connection: ReturnType<typeof openLiveConnection> | null = null;
    let unsubscribe: (() => void) | null = null;
    try {
      connection = openLiveConnection(() => tokenRef.current ?? '');
      connection.onDown?.(() => setLive(false));
      unsubscribe = connection.subscribe(
        name,
        JSON.parse(variablesKey) as OperationVariables[K],
        (data) => onDataRef.current(data),
        (message) => {
          setLive(false);
          console.warn(`live ${name}:`, message);
        },
        () => {
          setLive(true);
          onReadyRef.current?.();
        }
      );
    } catch (err) {
      console.warn(`live ${name} unavailable:`, err);
    }
    return () => {
      try {
        unsubscribe?.();
        connection?.close();
      } catch {
        /* closing a dead socket is not an error worth surfacing */
      }
    };
  }, [name, variablesKey, active]);

  return live;
}
