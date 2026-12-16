'use client';

/**
 * One box for the whole app: people, chats, circles, calendar events and files, found by name or title. Words inside old
 * messages are not searched (the backend has no search for messages); each chat's latest message is.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { listThreads, threadTitle, type Thread } from '@/lib/backend/chat';
import { searchUsers, type FoundUser } from '@/lib/backend/people';
import { listRemoteFiles } from '@/lib/backend/vault-sync';
import { listCommonsFeed } from '@/lib/backend/commons';
import { myAgenda, type GqlCalendarEvent } from '@/lib/calendar/graphql-calendar-client';
import { nameFor, useNames, handleOf } from '@/lib/app-shell/names';

interface Loaded {
  threads: Thread[];
  events: GqlCalendarEvent[];
  files: { key: string; name: string; where: string; href: string }[];
}
interface Hit {
  key: string;
  title: string;
  detail: string;
  href: string;
}
const DAY = 86_400_000;
const has = (text: string | null | undefined, q: string) => !!text && text.toLowerCase().includes(q);

export default function EverywhereSearch({ token }: { token: string }) {
  const [q, setQ] = useState('');
  const [data, setData] = useState<Loaded | null>(null);
  const [people, setPeople] = useState<FoundUser[]>([]);
  const box = useRef<HTMLInputElement>(null);
  useNames(data?.threads.map((t) => t.peerDid) ?? [], token);
  useEffect(() => box.current?.focus(), []);

  // The lists are read once; typing then filters them instantly. One that cannot be read is simply left out.
  useEffect(() => {
    let current = true;
    const now = Date.now();
    const or = <T,>(p: Promise<T>, empty: T) => p.catch(() => empty);
    void Promise.all([
      or(listThreads(token), []),
      or(myAgenda(new Date(now - 30 * DAY).toISOString(), new Date(now + 90 * DAY).toISOString(), token), []),
      or(listRemoteFiles('core', token), []),
      or(listCommonsFeed(token).then((p) => p.files), []),
    ]).then(([threads, events, mine, commons]) => {
      if (!current) return;
      setData({
        threads: threads.filter((t) => t.kind !== 'system'),
        events,
        files: [
          ...mine.map((f) => ({ key: `v${f.id}`, name: f.name ?? '', where: 'Your vault', href: '/vault' })),
          ...commons.map((f) => ({ key: `c${f.ownerDid}${f.id}`, name: f.name ?? '', where: 'Commons', href: '/commons' })),
        ],
      });
    });
    return () => {
      current = false;
    };
  }, [token]);

  const query = q.trim().toLowerCase();
  useEffect(() => {
    if (query.length < 2) return setPeople([]);
    let current = true;
    const timer = setTimeout(() => {
      searchUsers(query, token, { limit: 6 })
        .then((list) => current && setPeople(list.filter((p) => !p.isMe)))
        .catch(() => current && setPeople([]));
    }, 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, token]);

  const title = (t: Thread) => (t.kind === 'dm' && t.peerDid && nameFor(t.peerDid) !== handleOf(t.peerDid) ? nameFor(t.peerDid) : threadTitle(t));

  const groups = useMemo<[string, Hit[]][]>(() => {
    if (!query || !data) return [];
    const chats: Hit[] = data.threads
      .filter((t) => has(title(t), query) || has(t.lastPreview, query))
      .map((t) => ({
        key: t.threadKey ?? title(t),
        title: title(t),
        detail: t.lastPreview ?? '',
        href: t.kind === 'circle' && t.circleId ? `/circles?circle=${encodeURIComponent(t.circleId)}` : `/chat?with=${encodeURIComponent(handleOf(t.peerDid))}`,
      }));
    const events: Hit[] = data.events
      .filter((e) => has(e.title, query) || has(e.location, query))
      .map((e) => ({
        key: `${e.eventId}${e.occurrenceStart}`,
        title: e.title,
        detail: new Date(e.occurrenceStart ?? e.startsAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
        href: '/calendar',
      }));
    const files: Hit[] = data.files.filter((f) => has(f.name, query)).map((f) => ({ key: f.key, title: f.name, detail: f.where, href: f.href }));
    const found: Hit[] = people.map((p) => ({ key: p.did, title: p.displayName, detail: p.followsMe ? 'Follows you' : 'Say hello', href: `/chat?with=${encodeURIComponent(p.nickname)}` }));
    return ([['People', found], ['Chats and circles', chats], ['Calendar', events], ['Files', files]] as [string, Hit[]][]).filter(([, list]) => list.length > 0);
    // title() reads the name cache, which changes only together with a re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, data, people]);

  return (
    <div style={{ padding: '0 15px 8px' }} data-testid="everywhere">
      <div className="oli-screen-head" style={{ paddingLeft: 0, paddingRight: 0 }}>
        <h1>Search</h1>
        <p>Find people, chats, schedules and files from one place.</p>
      </div>
      <input ref={box} className="oli-input" style={{ width: '100%', marginTop: 10 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search everything…" aria-label="Search everything" data-testid="everywhere-input" />
      {query && data && groups.length === 0 && <p className="oli-hint" data-testid="everywhere-none">Nothing matches “{q.trim()}”. Try fewer letters.</p>}
      {query && !data && <p className="oli-hint">Looking…</p>}
      {groups.map(([label, list]) => (
        <section key={label}>
          <div className="oli-section-title" style={{ marginTop: 14 }}>{label}</div>
          {list.slice(0, 8).map((h) => (
            <Link key={h.key} href={h.href} className="oli-member-row" style={{ color: 'inherit', textDecoration: 'none' }} data-testid="everywhere-hit">
              <span className="oli-member-info">
                <span className="oli-member-name">{h.title}</span>
                <span className="oli-hint">{h.detail}</span>
              </span>
            </Link>
          ))}
        </section>
      ))}
    </div>
  );
}
