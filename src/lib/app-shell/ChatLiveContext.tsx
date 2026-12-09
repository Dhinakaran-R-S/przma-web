'use client';

/**
 * One chat channel for the whole signed-in app, so that:
 *  - I am shown online while the app is open, on any screen;
 *  - senders get "delivered" ticks;
 *  - the socket stays open when the token is renewed.
 *
 * Screens use useChatLive() and get null where there is no provider.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { openChatChannel, type ChatChannel, type ChatEvent, type OpenChatOptions } from '@/lib/backend/chat-channel';
import { registerWebDevice } from '@/lib/backend/chat-extra';
import { listThreads } from '@/lib/backend/chat';
import { startSocketCalls, stopSocketCalls } from '@/lib/backend/socket-call';
import { deviceId as browserDeviceId, deviceName } from '@/lib/backend/device-id';
import { UNREAD_CHANGED_EVENT } from '@/lib/backend/unread-events';
import { ensureFreshToken } from '@/lib/keycloak-auth';
import type { Activity } from '@/lib/backend/operations.generated';

export interface ChatLive {
  /** True while the channel is joined. */
  ready: boolean;
  subscribe(listener: (event: ChatEvent) => void): () => void;
  push(event: string, payload: object): Promise<Record<string, unknown>>;
}

const Context = createContext<ChatLive | null>(null);
export const useChatLive = (): ChatLive | null => useContext(Context);

/** How long arriving messages are collected before one "delivered" is sent for all of them. */
export const ACK_DELAY_MS = 600;

export function ChatLiveProvider({
  did,
  token,
  children,
  open = openChatChannel,
}: {
  did: string;
  token: string;
  children: React.ReactNode;
  /** Test hook. */
  open?: (options: OpenChatOptions) => ChatChannel;
}) {
  const [ready, setReady] = useState(false);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const channelRef = useRef<ChatChannel | null>(null);
  const listeners = useRef(new Set<(event: ChatEvent) => void>());

  useEffect(() => {
    const id = browserDeviceId();
    const waiting: Activity[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    /**
     * Tells the server this browser has the messages (two ticks for the sender).
     *
     * A chat with history OFF keeps its messages on the server only until they
     * are confirmed, and this browser keeps no copy of its own. So nothing is
     * confirmed while such a chat still has something unread.
     */
    async function confirm() {
      const channel = channelRef.current;
      if (!channel?.isReady() || waiting.length === 0) return;
      try {
        const unsaved = (await listThreads(tokenRef.current)).some((t) => t.keepHistory === false && (t.unreadCount ?? 0) > 0);
        if (unsaved || stopped) return;
        const batch = waiting.splice(0, waiting.length);
        const upToId = batch.reduce((max, m) => (m.id! > max ? m.id! : max), '');
        const senders = [...new Set(batch.map((m) => m.actorDid).filter((d): d is string => !!d && d !== did))];
        await channel.push('delivered', { up_to_id: upToId, from_dids: senders });
      } catch (err) {
        console.warn('delivery was not confirmed:', err);
      }
    }

    const confirmSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void confirm(), ACK_DELAY_MS);
    };

    async function renewToken() {
      try {
        // The server warns 60 seconds ahead, so ask for a token that outlives that.
        const fresh = await ensureFreshToken(90);
        if (fresh) await channelRef.current?.push('refresh_token', { token: fresh.token });
      } catch (err) {
        console.warn('live chat token was not renewed (it will reconnect):', err);
      }
    }

    function onEvent(event: ChatEvent) {
      if (event.type === 'ready') setReady(true);
      if (event.type === 'down') setReady(false);
      if (event.type === 'token_expiring') void renewToken();
      if (event.type === 'message' && event.message.direction !== 'out' && event.message.id) {
        waiting.push(event.message);
        confirmSoon();
      }
      listeners.current.forEach((listener) => listener(event));
    }

    // A browser that is not registered still works (the server treats it as "default").
    void registerWebDevice(id, deviceName(), tokenRef.current).catch((err) => console.warn('device not registered:', err));

    try {
      channelRef.current = open({ did, deviceId: id, getToken: () => tokenRef.current, onEvent });
    } catch (err) {
      console.warn('live chat unavailable:', err);
    }

    // Messages are sent over this websocket, not a new HTTP request each time.
    try {
      startSocketCalls(() => tokenRef.current);
    } catch (err) {
      console.warn('fast sending unavailable (HTTP is used):', err);
    }

    // Reading a history-off chat is what allows its messages to be confirmed.
    window.addEventListener(UNREAD_CHANGED_EVENT, confirmSoon);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener(UNREAD_CHANGED_EVENT, confirmSoon);
      channelRef.current?.close();
      channelRef.current = null;
      stopSocketCalls();
      setReady(false);
    };
  }, [did, open]);

  const value = useMemo<ChatLive>(
    () => ({
      ready,
      subscribe(listener) {
        listeners.current.add(listener);
        return () => void listeners.current.delete(listener);
      },
      push: (event, payload) => channelRef.current?.push(event, payload) ?? Promise.reject(new Error('live chat is not connected')),
    }),
    [ready]
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}
