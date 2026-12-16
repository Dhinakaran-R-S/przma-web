'use client';

/** The first screen: what this app is for, what is on today, and one tap to each part of it. */
import { VAULT_NAME } from '@/lib/labels';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import Icon, { type IconName } from '@/components/app-shell/Icon';
import { useAuth } from '@/lib/app-shell/AuthContext';
import { useAccess } from '@/lib/app-shell/AccessContext';
import { useUnreadCounts } from '@/lib/backend/useUnreadCount';
import { myAgenda, type GqlCalendarEvent } from '@/lib/calendar/graphql-calendar-client';
import { listThreads, sentAtToDate, threadTitle } from '@/lib/backend/chat';
import type { Thread } from '@/lib/backend/operations.generated';
import { avatarColor } from '@/lib/app-shell/avatar-color';
import './today.css';

const AREAS: { href: string; icon: IconName; title: string; about: string }[] = [
  { href: '/chat', icon: 'comments', title: 'Chats', about: 'Message people directly' },
  { href: '/circles', icon: 'users', title: 'Circles', about: 'Groups for family and teams' },
  { href: '/calendar', icon: 'calendar', title: 'Calendar', about: 'Plan and share your time' },
  { href: '/vault', icon: 'lock', title: VAULT_NAME, about: 'Keep your files private' },
  { href: '/notes', icon: 'book-open', title: 'Notes', about: 'Capture ideas before they slip away' },
  { href: '/commons', icon: 'globe', title: 'Commons', about: 'Files shared with everyone' },
];

const GUIDE_KEY = 'przma-getting-started';
const STEPS = [
  { href: '/chat?view=contacts&tab=find', title: 'Find your people', about: 'Search by name, then say hello or follow them.' },
  { href: '/circles', title: 'Start a circle', about: 'A shared space for your family or team.' },
  { href: '/calendar', title: 'Add your first schedule', about: 'Share the calendar so everyone knows the plan.' },
  { href: '/vault', title: 'Keep a file safe', about: `Your ${VAULT_NAME.toLowerCase()} is private unless you choose to share.` },
];

/** "9:12 am" today, "Mon" this week, "3 Dec" before that. */
export function shortWhen(at: Date, now = new Date()): string {
  if (at.toDateString() === now.toDateString()) return at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (now.getTime() - at.getTime() < 6 * 86400000) return at.toLocaleDateString([], { weekday: 'short' });
  return at.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/** One quiet line under the greeting, for the time of day. */
export function stillLine(hour: number): string {
  return hour < 12 ? 'Begin gently. The day will unfold.' : hour < 17 ? 'Take a breath before the next thing.' : 'Let the day settle. Nothing more is needed.';
}

export function greeting(hour: number): string {
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

export default function TodayHub() {
  const { session } = useAuth();
  const { displayName } = useAccess();
  const token = session?.token;
  const unread = useUnreadCounts(token, '/oli');
  const [today, setToday] = useState<GqlCalendarEvent[] | null>(null);
  const [recent, setRecent] = useState<Thread[]>([]);
  const [guide, setGuide] = useState(false);
  // Shown until the person closes it (this browser remembers).
  useEffect(() => {
    try {
      setGuide(localStorage.getItem(GUIDE_KEY) !== 'done');
    } catch {
      setGuide(true);
    }
  }, []);
  const closeGuide = () => {
    setGuide(false);
    try {
      localStorage.setItem(GUIDE_KEY, 'done');
    } catch {
      /* it simply shows again next time */
    }
  };

  useEffect(() => {
    if (!token) return;
    let current = true;
    const now = new Date();
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);
    myAgenda(now.toISOString(), end.toISOString(), token)
      .then((list) => current && setToday([...list].sort((a, b) => Date.parse(a.occurrenceStart ?? a.startsAt) - Date.parse(b.occurrenceStart ?? b.startsAt))))
      .catch(() => current && setToday(null)); // the rest of the screen works without it
    return () => {
      current = false;
    };
  }, [token]);

  useEffect(() => {
    if (!token) return;
    let current = true;
    listThreads(token)
      .then((list) => current && setRecent(list.filter((t) => t.kind !== 'system').sort((a, b) => Number(b.lastAt ?? 0) - Number(a.lastAt ?? 0)).slice(0, 4)))
      .catch(() => undefined); // the rest of the screen works without it
    return () => {
      current = false;
    };
  }, [token]);

  if (!session) return null;
  const name = displayName || session.nickname;
  const badge = (href: string) => (href === '/chat' ? unread.chats : 0);

  return (
    <section className="today" data-testid="today-hub">
      <header>
        <h1>{greeting(new Date().getHours())}, {name}</h1>
        <p>Your private space to talk, plan and keep what matters.</p>
        <p className="today-still"><span className="still-light" aria-hidden="true" />{stillLine(new Date().getHours())}</p>
      </header>

      {guide && (
        <div className="today-guide" data-testid="getting-started">
          <div className="today-guide-head">
            <h2>New here? Four easy first steps</h2>
            <button type="button" onClick={closeGuide} aria-label="Close the guide">Got it</button>
          </div>
          <ol>
            {STEPS.map((s) => (
              <li key={s.href}>
                <Link href={s.href}><strong>{s.title}</strong><small>{s.about}</small></Link>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="today-cards">
        <section className="today-card" aria-labelledby="today-plan">
          <div className="today-card-head">
            <h2 id="today-plan">{new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
            <Link href="/calendar">Open calendar</Link>
          </div>
          {today === null ? (
            <p className="today-quiet">See what is planned in your calendar.</p>
          ) : today.length === 0 ? (
            <p className="today-quiet">Nothing else planned today</p>
          ) : (
            <ol className="today-plan">
              {today.slice(0, 5).map((e, i) => (
                <li key={`${e.eventId}-${e.occurrenceStart}`} className={i === 0 ? 'is-next' : undefined}>
                  <Link href="/calendar">
                    <time>{e.allDay ? 'All day' : new Date(e.occurrenceStart ?? e.startsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                    <span className="today-what">
                      {e.title}
                      {e.location && <small>{e.location}</small>}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="today-card" aria-labelledby="today-waiting">
          <div className="today-card-head">
            <h2 id="today-waiting">{unread.chats + unread.notifications === 0 ? 'Recent chats' : 'Waiting for you'}</h2>
            <Link href="/notifications">
              {unread.chats + unread.notifications === 0
                ? 'You are all caught up'
                : [unread.chats ? `${unread.chats} unread message${unread.chats === 1 ? '' : 's'}` : '', unread.notifications ? `${unread.notifications} notification${unread.notifications === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}
            </Link>
          </div>
          {recent.length === 0 ? (
            <p className="today-quiet">Your latest chats will show here.</p>
          ) : (
            <ul className="today-chats" data-testid="today-chats">
              {recent.map((t) => {
                const title = threadTitle(t);
                const at = sentAtToDate(t.lastAt);
                return (
                  <li key={t.threadKey}>
                    <Link href="/chat">
                      <span className="oli-circle-avatar" style={{ background: avatarColor(title) }} aria-hidden="true">{title.slice(0, 2).toUpperCase()}</span>
                      <span className="today-what">
                        {title}
                        <small>{t.lastPreview}</small>
                      </span>
                      <span className="today-when">
                        {at && shortWhen(at)}
                        {(t.unreadCount ?? 0) > 0 && <em className="oli-side-badge" aria-label={`${t.unreadCount} unread`}>{t.unreadCount}</em>}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <nav className="today-areas" aria-label="Everything in the app">
        {AREAS.map((a) => (
          <Link key={a.href} href={a.href} className="today-area">
            <span className="today-icon"><Icon name={a.icon} size={19} strokeWidth={1.8} /></span>
            <strong>{a.title}</strong>
            <small>{a.about}</small>
            {badge(a.href) > 0 && <em aria-label={`${badge(a.href)} unread`}>{badge(a.href)}</em>}
          </Link>
        ))}
      </nav>
    </section>
  );
}
