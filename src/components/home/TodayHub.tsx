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

export function greeting(hour: number): string {
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

export default function TodayHub() {
  const { session } = useAuth();
  const { displayName } = useAccess();
  const token = session?.token;
  const unread = useUnreadCounts(token, '/oli');
  const [today, setToday] = useState<GqlCalendarEvent[] | null>(null);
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

  if (!session) return null;
  const name = displayName || session.nickname;
  const badge = (href: string) => (href === '/chat' ? unread.chats : 0);

  return (
    <section className="today" data-testid="today-hub">
      <header>
        <h1>{greeting(new Date().getHours())}, {name}</h1>
        <p>Your private space to talk, plan and keep what matters.</p>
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
        <Link href="/calendar" className="today-card">
          <h2>Today</h2>
          {today === null ? (
            <p className="today-quiet">Open your calendar</p>
          ) : today.length === 0 ? (
            <p className="today-quiet">Nothing else planned today</p>
          ) : (
            <ul>
              {today.slice(0, 3).map((e) => (
                <li key={`${e.eventId}-${e.occurrenceStart}`}>
                  <time>{e.allDay ? 'All day' : new Date(e.occurrenceStart ?? e.startsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                  <span>{e.title}</span>
                </li>
              ))}
            </ul>
          )}
        </Link>
        <Link href="/notifications" className="today-card">
          <h2>Waiting for you</h2>
          <p className={unread.chats + unread.notifications ? '' : 'today-quiet'}>
            {unread.chats + unread.notifications === 0
              ? 'You are all caught up'
              : [unread.chats ? `${unread.chats} unread message${unread.chats === 1 ? '' : 's'}` : '', unread.notifications ? `${unread.notifications} notification${unread.notifications === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}
          </p>
        </Link>
      </div>

      <nav className="today-areas" aria-label="Everything in the app">
        {AREAS.map((a) => (
          <Link key={a.href} href={a.href} className="today-area">
            <span className="today-icon"><Icon name={a.icon} size={18} /></span>
            <strong>{a.title}</strong>
            <small>{a.about}</small>
            {badge(a.href) > 0 && <em aria-label={`${badge(a.href)} unread`}>{badge(a.href)}</em>}
          </Link>
        ))}
      </nav>
    </section>
  );
}
