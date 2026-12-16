'use client';

import { VAULT_NAME } from '@/lib/labels';
import { useState } from 'react';
import Icon, { IconName } from './Icon';

// 'activity' is new — not in the original desktop app's tab set. Added here
// because it's a real, working screen (activity-log.ts), not a placeholder,
// so it belongs in navigation rather than hidden behind a direct URL only.
export type OliTab = 'oli' | 'search' | 'vault' | 'circles' | 'commons' | 'notes' | 'time' | 'chat' | 'create' | 'activity' | 'notifications' | 'canvas' | 'calendar';

const TABS: { key: OliTab; title: string; icon: IconName }[] = [
  { key: 'oli', title: 'Home', icon: 'home' },
  { key: 'search', title: 'Search', icon: 'search' },
  // Talking to people first, then content, then planning.
  { key: 'chat', title: 'Chats', icon: 'comments' },
  { key: 'circles', title: 'Circles', icon: 'users' },
  { key: 'vault', title: VAULT_NAME, icon: 'lock' },
  { key: 'commons', title: 'Commons', icon: 'globe' },
  { key: 'notes', title: 'Notes', icon: 'book-open' },
  { key: 'canvas', title: 'Canvas', icon: 'layout-grid' },
  { key: 'calendar', title: 'Calendar', icon: 'calendar' },
  { key: 'time', title: 'Time', icon: 'clock' },
  { key: 'notifications', title: 'Notifications', icon: 'bell' },
  { key: 'activity', title: 'Activity', icon: 'list' },
  { key: 'create', title: 'Create', icon: 'bolt' },
];

/** Used now and then, so kept out of the way. */
const IN_MORE: OliTab[] = ['time', 'activity', 'create'];
const ON_PHONE: OliTab[] = ['oli', 'chat', 'circles', 'calendar'];

/**
 * Collapsed icon-rail that expands on hover. By default only the icons show
 * and the active tab is highlighted — everything else is a bare glyph — so
 * the nav stays out of the way. Hovering slides the full labels in as an
 * overlay, so the content area never reflows. Picking a tab collapses it
 * back immediately (even while still hovering) — `expanded` is plain React
 * state driven by mouse enter/leave rather than CSS :hover, specifically so
 * a click can force it shut without waiting for the pointer to actually
 * leave. The active item also drives a sliding accent indicator.
 */
export default function SideNav({
  active,
  onSelect,
  chatBadge = 0,
  notificationBadge = 0,
  hidden = [],
}: {
  /** null on screens that have no tab of their own (settings, people, …). */
  active: OliTab | null;
  onSelect: (tab: OliTab) => void;
  /** Unread messages (Chats). */
  chatBadge?: number;
  /** Unread notices (Notifications). */
  notificationBadge?: number;
  /** Sections the person's plan or role does not include. */
  hidden?: OliTab[];
}) {
  const [expanded, setExpanded] = useState(false);
  const [more, setMore] = useState(false);
  const available = TABS.filter((t) => !hidden.includes(t.key));
  // Everyday places first; the rest wait under "More" (and show themselves while you are on one of them).
  const open = more || (!!active && IN_MORE.includes(active));
  // All are in the page; a phone shows only the primary ones until More is tapped (polish.css).
  const tabs = [...available.filter((t) => !IN_MORE.includes(t.key)), ...(open ? available.filter((t) => IN_MORE.includes(t.key)) : [])];
  const activeIndex = tabs.findIndex((t) => t.key === active);

  const selectTab = (tab: OliTab) => {
    onSelect(tab);
    setMore(false);
    setExpanded(false);
  };

  return (
    <nav
      className={`oli-side${expanded ? ' expanded' : ''}${more ? ' more-open' : ''}`}
      aria-label="Primary"
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
    >
      <div className="oli-side-inner">
        {/* Sliding accent indicator — one bar that moves to the active row. */}
        {activeIndex >= 0 && (
          <span
            className="oli-side-indicator"
            style={{ transform: `translateY(${activeIndex * 52}px)` }}
            aria-hidden="true"
          />
        )}

        <div className="oli-side-list">
          {tabs.map((tab) => {
            const isActive = active === tab.key;
            const badge = tab.key === 'chat' ? chatBadge : tab.key === 'notifications' ? notificationBadge : 0;
            return (
              <button
                key={tab.key}
                className={`oli-side-item${isActive ? ' active' : ''}`}
                onClick={() => selectTab(tab.key)}
                title={tab.title}
                data-primary={ON_PHONE.includes(tab.key) ? '' : undefined}
                aria-current={isActive ? 'page' : undefined}
              >
                <span className="oli-side-icon">
                  <Icon name={tab.icon} size={18} />
                  {badge > 0 && <span className="oli-side-dot" aria-hidden="true" />}
                </span>
                <span className="oli-side-label">{tab.title}</span>
                {badge > 0 && <span className="oli-side-badge">{badge > 99 ? '99+' : badge}</span>}
              </button>
            );
          })}
          {(
            <button type="button" className="oli-side-item" data-primary="" onClick={() => setMore((v) => !v)} title={more ? 'Less' : 'More'} aria-expanded={more} data-testid="nav-more">
              <span className="oli-side-icon"><Icon name="dots" size={18} /></span>
              <span className="oli-side-label">{more ? 'Less' : 'More'}</span>
            </button>
          )}
        </div>
      </div>
    </nav>
  );
}
