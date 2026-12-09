/**
 * chat-channel.ts
 * ───────────────
 * The backend's live chat channel ("chat:<my did>", chat_channel.ex), on the
 * same websocket address as the GraphQL subscriptions. It carries what the
 * subscriptions do not: delivered / read ticks, typing in direct chats, who is
 * online, reactions, pins, my own messages sent from another device, and the
 * warning that the socket's token is about to expire.
 *
 * The server speaks snake_case here (unlike GraphQL); everything is turned into
 * the same camelCase shapes the rest of the app uses before it leaves this file.
 */
import { Socket } from 'phoenix';
import { toSocketUrl } from '@/lib/net/secure-url';
import { BACKEND_SOCKET_PATH } from './subscriptions';
import type { Activity } from './operations.generated';

export type TickStatus = 'delivered' | 'read';

export interface PresenceInfo {
  did: string;
  online: boolean;
  /** False when this person does not let me see their status. */
  visible: boolean;
  lastSeenAt: string | null;
}

export type ChatEvent =
  | { type: 'message'; message: Activity }
  | { type: 'receipt'; threadKey: string; status: TickStatus; upToId: string; byDid: string }
  | { type: 'typing'; fromDid: string; typing: boolean }
  | { type: 'presence'; presence: PresenceInfo }
  | { type: 'reaction'; threadKey: string; id: string; did: string; emoji: string | null; at: number }
  | { type: 'pin'; threadKey: string; id: string; pinned: boolean; byDid: string }
  | { type: 'token_expiring' }
  /** The channel was joined (again): fetch whatever may have been missed. */
  | { type: 'ready' }
  | { type: 'down' };

type Raw = Record<string, unknown>;

const camel = (key: string) => key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

export function toActivity(raw: unknown): Activity {
  return Object.fromEntries(Object.entries((raw ?? {}) as Raw).map(([k, v]) => [camel(k), v])) as Activity;
}

export function toPresence(raw: unknown): PresenceInfo {
  const p = (raw ?? {}) as Raw;
  return {
    did: String(p.did ?? ''),
    online: p.online === true,
    visible: p.visible !== false,
    lastSeenAt: (p.last_seen_at ?? p.lastSeenAt ?? null) as string | null,
  };
}

/** Server event name + payload → app event. Unknown or malformed events are ignored. */
export function toChatEvent(name: string, payload: unknown): ChatEvent | null {
  const p = (payload ?? {}) as Raw;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (name) {
    case 'message':
      return { type: 'message', message: toActivity(p) };
    case 'receipt':
      if (p.status !== 'delivered' && p.status !== 'read') return null;
      return { type: 'receipt', threadKey: text(p.thread_key), status: p.status, upToId: text(p.up_to_id), byDid: text(p.by_did) };
    case 'typing':
      return { type: 'typing', fromDid: text(p.from_did), typing: p.typing === true };
    case 'presence':
      return { type: 'presence', presence: toPresence(p) };
    case 'reaction':
      return {
        type: 'reaction',
        threadKey: text(p.thread_key),
        id: text(p.id),
        did: text(p.did),
        emoji: typeof p.emoji === 'string' ? p.emoji : null,
        at: Number(p.at ?? 0),
      };
    case 'pin':
      return { type: 'pin', threadKey: text(p.thread_key), id: text(p.id), pinned: p.status === 'pinned', byDid: text(p.by_did) };
    case 'token_expiring':
      return { type: 'token_expiring' };
    default:
      return null;
  }
}

const SERVER_EVENTS = ['message', 'receipt', 'typing', 'presence', 'reaction', 'pin', 'token_expiring'];

/** Minimal shapes of the phoenix client, so tests can inject a fake. */
interface Push {
  receive(status: string, cb: (resp: any) => void): Push;
}
interface Channel {
  join(): Push;
  push(event: string, payload: object): Push;
  on(event: string, cb: (payload: any) => void): unknown;
  onError(cb: (e: unknown) => void): unknown;
  leave(): unknown;
}
export interface ChatSocket {
  connect(): void;
  disconnect(): void;
  channel(topic: string, params?: object): Channel;
}

export interface ChatChannel {
  /** Sends a client event and resolves with the server's reply. Rejects when refused or not connected. */
  push(event: string, payload: object): Promise<Record<string, unknown>>;
  isReady(): boolean;
  close(): void;
}

export interface OpenChatOptions {
  did: string;
  deviceId: string;
  getToken: () => string;
  onEvent: (event: ChatEvent) => void;
  /** Test hooks. */
  createSocket?: (url: string) => ChatSocket;
  location?: Parameters<typeof toSocketUrl>[1];
}

export function openChatChannel(options: OpenChatOptions): ChatChannel {
  const url = toSocketUrl(BACKEND_SOCKET_PATH, options.location);
  const socket: ChatSocket =
    options.createSocket?.(url) ??
    (new Socket(url, { params: () => ({ token: options.getToken(), device: options.deviceId }) }) as unknown as ChatSocket);
  let ready = false;
  let closed = false;

  const emit = (event: ChatEvent) => {
    if (!closed) options.onEvent(event);
  };

  socket.connect();
  const channel = socket.channel(`chat:${options.did}`, { device_id: options.deviceId });

  for (const name of SERVER_EVENTS) {
    channel.on(name, (payload) => {
      const event = toChatEvent(name, payload);
      if (event) emit(event);
    });
  }
  channel.onError(() => {
    ready = false;
    emit({ type: 'down' });
  });

  // Phoenix runs this again after every rejoin.
  channel.join().receive('ok', (reply: { pending?: unknown[] }) => {
    ready = true;
    emit({ type: 'ready' });
    for (const item of reply?.pending ?? []) emit({ type: 'message', message: toActivity(item) });
  });

  return {
    isReady: () => ready,
    push(event, payload) {
      if (!ready || closed) return Promise.reject(new Error('live chat is not connected'));
      return new Promise((resolve, reject) => {
        channel
          .push(event, payload)
          .receive('ok', (resp) => resolve((resp ?? {}) as Record<string, unknown>))
          .receive('error', (resp: { reason?: string }) => reject(new Error(resp?.reason ?? 'refused')))
          .receive('timeout', () => reject(new Error('live chat did not answer')));
      });
    },
    close() {
      closed = true;
      ready = false;
      channel.leave();
      socket.disconnect();
    },
  };
}
