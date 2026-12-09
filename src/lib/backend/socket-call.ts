/**
 * socket-call.ts
 * ──────────────
 * Sends a message over the websocket that is already open, instead of a fresh HTTP request
 * (no new connection, no TLS handshake, no proxy hop). The backend's socket accepts ordinary GraphQL
 * documents on its Absinthe channel, and runs them with the same signed-in user as the HTTP endpoint.
 *
 * It is only an accelerator: when the socket is not joined, or anything goes wrong, the caller sends
 * over HTTP instead. That is safe because the backend returns the first message for a repeated clientId.
 */
import { Socket } from 'phoenix';
import { toSocketUrl } from '@/lib/net/secure-url';
import { BACKEND_SOCKET_PATH } from './subscriptions';

/** Operations that are sent over the socket when it is open. */
export const SOCKET_OPERATIONS: ReadonlySet<string> = new Set(['sendMessage', 'sendCircleMessage']);

const WAIT_MS = 8000;

interface Push {
  receive(status: string, cb: (resp: any) => void): Push;
}
interface Control {
  join(): Push;
  push(event: string, payload: object): Push;
  leave(): unknown;
}
interface Sock {
  connect(): void;
  disconnect(): void;
  channel(topic: string, params?: object): Control;
}

let socket: Sock | null = null;
let control: Control | null = null;
let joined = false;

/** Opens the connection (once). Call after sign-in; `stopSocketCalls` on sign-out. */
export function startSocketCalls(getToken: () => string, createSocket?: (url: string) => Sock): void {
  if (socket) return;
  const sock = createSocket?.(toSocketUrl(BACKEND_SOCKET_PATH)) ?? (new Socket(toSocketUrl(BACKEND_SOCKET_PATH), { params: () => ({ token: getToken() }) }) as unknown as Sock);
  socket = sock;
  sock.connect();
  control = sock.channel('__absinthe__:control', {});
  control.join().receive('ok', () => (joined = true)).receive('error', () => (joined = false));
}

export function stopSocketCalls(): void {
  joined = false;
  try {
    control?.leave();
    socket?.disconnect();
  } catch {
    /* already closed */
  }
  socket = null;
  control = null;
}

export const socketReady = (): boolean => joined && !!control;

/** Runs one GraphQL document over the socket. Rejects (so the caller can use HTTP) on any failure. */
export function callOverSocket(document: string, variables: object): Promise<Record<string, unknown>> {
  const ch = control;
  if (!ch || !joined) return Promise.reject(new Error('socket not ready'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket did not answer')), WAIT_MS);
    ch.push('doc', { query: document, variables })
      .receive('ok', (resp: { data?: Record<string, unknown>; errors?: unknown[] }) => {
        clearTimeout(timer);
        if (resp?.errors?.length || !resp?.data) reject(new Error('socket call had errors'));
        else resolve(resp.data);
      })
      .receive('error', () => {
        clearTimeout(timer);
        reject(new Error('socket refused'));
      })
      .receive('timeout', () => {
        clearTimeout(timer);
        reject(new Error('socket timed out'));
      });
  });
}
