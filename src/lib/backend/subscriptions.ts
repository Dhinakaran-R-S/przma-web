/**
 * subscriptions.ts
 * ─────────────────
 * Live updates over the backend's websocket (Absinthe subscriptions carried on
 * Phoenix channels):
 *
 *   const live = openLiveConnection(() => session.token);
 *   const stop = live.subscribe('calendarUpdated', { calendarId }, (u) => refetch());
 *   ...
 *   stop(); live.close();
 *
 * Transport rules:
 *  - The socket URL is built by toSocketUrl(), so an https page always gets
 *    wss:// and ws:// is only ever produced for a localhost dev page.
 *  - The Keycloak token is read through a function on every (re)connect, so a
 *    refreshed token is used when the socket reconnects after expiry.
 *  - Subscriptions are re-sent automatically after a reconnect (Phoenix re-joins
 *    the control channel; the server forgets old subscription ids).
 *
 * The backend's socket takes the token as a ?token= query parameter (see its
 * UserSocket), which is why it only ever travels over wss:// here.
 */
import { Socket } from 'phoenix';
import { toSocketUrl } from '@/lib/net/secure-url';
import { OPERATIONS, type OperationName, type OperationResult, type OperationVariables } from './operations.generated';

/** Same-origin path that the Next.js rewrite forwards to the backend's /socket. */
export const BACKEND_SOCKET_PATH = '/api/przma-proxy/socket';

type SubscriptionName = {
  [K in OperationName]: (typeof OPERATIONS)[K]['kind'] extends 'subscription' ? K : never;
}[OperationName];

export interface LiveConnection {
  subscribe<K extends SubscriptionName>(
    name: K,
    variables: OperationVariables[K],
    onData: (data: NonNullable<OperationResult[K]>) => void,
    onError?: (message: string) => void,
    /** Called each time the server accepts the subscription: at first, and after every reconnect. */
    onReady?: () => void
  ): () => void;
  /** Called when the websocket drops or cannot connect. */
  onDown(listener: () => void): void;
  close(): void;
}

/** Minimal shapes of the phoenix client, so tests can inject a fake. */
interface PhxPush {
  receive(status: string, cb: (resp: any) => void): PhxPush;
}
interface PhxChannel {
  join(): PhxPush;
  push(event: string, payload: object): PhxPush;
  on(event: string, cb: (payload: any) => void): number;
  leave(): PhxPush;
}
interface PhxSocket {
  connect(): void;
  disconnect(): void;
  channel(topic: string, params?: object): PhxChannel;
  onError(cb: (e: unknown) => void): unknown;
  onClose?(cb: (e: unknown) => void): unknown;
}

export interface OpenOptions {
  /** Test hook: build the socket yourself. */
  createSocket?: (url: string, getToken: () => string) => PhxSocket;
  /** Test hook: page location for toSocketUrl. */
  location?: Parameters<typeof toSocketUrl>[1];
}

export function openLiveConnection(getToken: () => string, options: OpenOptions = {}): LiveConnection {
  const url = toSocketUrl(BACKEND_SOCKET_PATH, options.location);
  const socket: PhxSocket =
    options.createSocket?.(url, getToken) ??
    (new Socket(url, { params: () => ({ token: getToken() }) }) as unknown as PhxSocket);

  const downListeners = new Set<() => void>();
  const down = () => downListeners.forEach((listener) => listener());
  socket.onError?.(down);
  socket.onClose?.(down);

  socket.connect();

  // One Absinthe control channel carries every subscription of this connection.
  const control = socket.channel('__absinthe__:control', {});
  let joined = false;
  // Every live subscription's "send it to the server" step. Phoenix re-runs the
  // join callback on each rejoin after a dropped connection, and the server has
  // forgotten our old subscription ids by then, so they are all sent again.
  const active = new Set<() => void>();
  control.join().receive('ok', () => {
    joined = true;
    [...active].forEach((run) => run());
  });

  const handlers = new Map<string, (payload: any) => void>();
  control.on('subscription:data', (payload: { subscriptionId: string; result?: { data?: Record<string, unknown> } }) => {
    handlers.get(payload.subscriptionId)?.(payload);
  });

  return {
    subscribe(name, variables, onData, onError, onReady) {
      const def = OPERATIONS[name];
      let subscriptionId: string | null = null;
      let stopped = false;

      const start = () => {
        if (stopped) return;
        control
          .push('doc', { query: def.document, variables })
          .receive('ok', (resp: { subscriptionId?: string }) => {
            if (!resp.subscriptionId) return;
            if (subscriptionId) handlers.delete(subscriptionId); // replaced after a reconnect
            subscriptionId = resp.subscriptionId;
            handlers.set(subscriptionId, (payload) => {
              const data = payload.result?.data?.[name];
              if (data != null) onData(data as NonNullable<OperationResult[typeof name]>);
            });
            onReady?.();
          })
          .receive('error', (resp: { errors?: { message: string }[] }) => {
            onError?.(resp.errors?.map((e) => e.message).join('; ') ?? 'subscription refused');
          });
      };

      active.add(start);
      if (joined) start();

      return () => {
        stopped = true;
        active.delete(start);
        if (subscriptionId) {
          handlers.delete(subscriptionId);
          control.push('unsubscribe', { subscriptionId });
        }
      };
    },
    onDown(listener) {
      downListeners.add(listener);
    },
    close() {
      downListeners.clear();
      active.clear();
      handlers.clear();
      control.leave();
      socket.disconnect();
    },
  };
}
