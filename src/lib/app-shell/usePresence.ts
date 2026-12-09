'use client';

/**
 * Who is online, for any list of people on screen.
 *
 * The backend only reveals a status to people the other person knows: they have
 * added me as a contact, or they have a direct chat with me. Everyone else comes
 * back with visible=false.
 *
 * Live changes arrive on the chat channel after "watch". Asking to watch the same
 * person twice would make the server send every change twice, so each person is
 * watched once per channel join. Everything else (and a once-a-minute refresh,
 * which also notices new contacts and privacy changes) is a plain query.
 */
import { useEffect, useRef, useState } from 'react';
import { useChatLive, type ChatLive } from './ChatLiveContext';
import { getPresenceMany } from '@/lib/backend/chat-extra';
import { toPresence, type PresenceInfo } from '@/lib/backend/chat-channel';

export const PRESENCE_REFRESH_MS = 60_000;
/**
 * Asks every list on screen to re-read who is online now. Used right after a first message is sent or received:
 * that is the moment the backend starts to show the two people to each other.
 */
export const PRESENCE_REFRESH_EVENT = 'przma:presence-refresh';
export const refreshPresenceNow = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PRESENCE_REFRESH_EVENT));
};
/** The backend answers for at most this many people per call. */
const PER_CALL = 50;

/** People already watched on the current join. The object changes when the channel rejoins. */
const watchedBy = new WeakMap<ChatLive, Set<string>>();

const chunks = (list: string[]) =>
  Array.from({ length: Math.ceil(list.length / PER_CALL) }, (_, i) => list.slice(i * PER_CALL, (i + 1) * PER_CALL));

async function watch(live: ChatLive, watched: Set<string>, dids: string[]): Promise<PresenceInfo[]> {
  dids.forEach((did) => watched.add(did)); // before the reply, so nothing else asks meanwhile
  try {
    const reply = await live.push('watch', { dids });
    const rows = ((reply.presence as unknown[] | undefined) ?? []).map(toPresence);
    // The server only follows those I may see; the others can be asked again later.
    rows.filter((p) => !p.visible).forEach((p) => watched.delete(p.did));
    return rows;
  } catch (err) {
    dids.forEach((did) => watched.delete(did));
    throw err;
  }
}

export function usePresence(dids: (string | null | undefined)[], token: string): Map<string, PresenceInfo> {
  const [seen, setSeen] = useState<Map<string, PresenceInfo>>(new Map());
  const live = useChatLive();
  const wanted = [...new Set(dids.filter((d): d is string => !!d))].sort();
  const key = wanted.join(' ');
  const wantedRef = useRef(new Set<string>());
  wantedRef.current = new Set(wanted);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  const merge = (rows: PresenceInfo[]) =>
    setSeen((current) => {
      const next = new Map(current);
      rows.forEach((p) => next.set(p.did, p));
      return next;
    });
  const mergeRef = useRef(merge);
  mergeRef.current = merge;

  const seenRef = useRef(seen);
  seenRef.current = seen;
  const refreshRef = useRef<() => void>(() => undefined);

  const subscribe = live?.subscribe;
  useEffect(
    () =>
      subscribe?.((event) => {
        if (event.type === 'presence' && wantedRef.current.has(event.presence.did)) mergeRef.current([event.presence]);
        // A message from someone whose status was hidden: they may be visible to me now.
        if (event.type === 'message') {
          const who = event.message.actorDid;
          if (who && wantedRef.current.has(who) && seenRef.current.get(who)?.visible !== true) refreshRef.current();
        }
      }),
    [subscribe]
  );

  const ready = !!live?.ready;
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(() => {
    if (!key) return;
    let current = true;

    function refresh() {
      const channel = liveRef.current;
      const all = key.split(' ');
      let ask = all;
      const calls: Promise<PresenceInfo[]>[] = [];
      if (channel?.ready) {
        let watched = watchedBy.get(channel);
        if (!watched) watchedBy.set(channel, (watched = new Set()));
        const fresh = all.filter((did) => !watched.has(did));
        ask = all.filter((did) => watched.has(did));
        for (const part of chunks(fresh)) calls.push(watch(channel, watched, part));
      }
      for (const part of chunks(ask)) calls.push(getPresenceMany(part, tokenRef.current));
      for (const call of calls) {
        // A status that cannot be read is simply not shown.
        void call.then((rows) => current && mergeRef.current(rows)).catch(() => undefined);
      }
    }

    refresh();
    refreshRef.current = refresh;
    const timer = setInterval(refresh, PRESENCE_REFRESH_MS);
    window.addEventListener(PRESENCE_REFRESH_EVENT, refresh);
    return () => {
      current = false;
      clearInterval(timer);
      window.removeEventListener(PRESENCE_REFRESH_EVENT, refresh);
    };
  }, [key, ready]);

  return seen;
}
