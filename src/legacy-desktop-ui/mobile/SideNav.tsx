import { useState } from 'react';
import Icon, { IconName } from './Icon';

export type OliTab = 'oli' | 'vault' | 'circles' | 'commons' | 'notes' | 'time' | 'chat' | 'create';

const TABS: { key: OliTab; title: string; icon: IconName }[] = [
  { key: 'oli', title: 'Oli', icon: 'crown' },
  { key: 'vault', title: 'Vault', icon: 'lock' },
  { key: 'circles', title: 'Circles', icon: 'users' },
  { key: 'commons', title: 'Commons', icon: 'globe' },
  { key: 'notes', title: 'Notes', icon: 'book-open' },
  { key: 'time', title: 'Time', icon: 'clock' },
  { key: 'chat', title: 'Inbox', icon: 'inbox' },
  { key: 'create', title: 'Create', icon: 'bolt' },
];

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
}: {
  active: OliTab;
  onSelect: (tab: OliTab) => void;
  chatBadge?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const activeIndex = Math.max(0, TABS.findIndex((t) => t.key === active));

  const selectTab = (tab: OliTab) => {
    onSelect(tab);
    setExpanded(false);
  };

  return (
    <nav
      className={`oli-side${expanded ? ' expanded' : ''}`}
      aria-label="Primary"
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
    >
      <div className="oli-side-inner">
        {/* Sliding accent indicator — one bar that moves to the active row. */}
        <span
          className="oli-side-indicator"
          style={{ transform: `translateY(${activeIndex * 52}px)` }}
          aria-hidden="true"
        />

        <div className="oli-side-list">
          {TABS.map((tab) => {
            const isActive = active === tab.key;
            return (
              <button
                key={tab.key}
                className={`oli-side-item${isActive ? ' active' : ''}`}
                onClick={() => selectTab(tab.key)}
                title={tab.title}
                aria-current={isActive ? 'page' : undefined}
              >
                <span className="oli-side-icon">
                  <Icon name={tab.icon} size={18} />
                  {tab.key === 'chat' && chatBadge > 0 && (
                    <span className="oli-side-dot" aria-hidden="true" />
                  )}
                </span>
                <span className="oli-side-label">{tab.title}</span>
                {tab.key === 'chat' && chatBadge > 0 && (
                  <span className="oli-side-badge">{chatBadge > 99 ? '99+' : chatBadge}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
