'use client';

/**
 * A list of files that looks and behaves like a music playlist: a big cover header, a round main button, and numbered rows
 * with a title and subtitle, the date and the size, an open button on hover, and a ⋮ menu. Used by the Vault and by Commons.
 */
import type { ReactNode } from 'react';
import './playlist.css';

export function PlaylistHero({ icon, kicker, title, meta, tone = 'green' }: { icon: ReactNode; kicker: string; title: string; meta: ReactNode; tone?: 'green' | 'blue' | 'gold' }) {
  return (
    <header className={`pl-hero tone-${tone}`} data-testid="playlist-hero">
      <div className="pl-cover" aria-hidden="true">{icon}</div>
      <div className="pl-hero-text">
        <span className="pl-kicker">{kicker}</span>
        <h1>{title}</h1>
        <p className="pl-meta">{meta}</p>
      </div>
    </header>
  );
}

export function PlaylistBar({ primary, children }: { primary?: { label: string; onClick: () => void; busy?: boolean }; children?: ReactNode }) {
  return (
    <div className="pl-bar">
      {primary && (
        <button type="button" className="pl-play" onClick={primary.onClick} aria-label={primary.label} title={primary.label} disabled={primary.busy} data-testid="playlist-primary">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z" /></svg>
        </button>
      )}
      {children}
    </div>
  );
}

export interface PlaylistColumns {
  /** Show a "Shared by" column (Commons). */
  owner?: boolean;
}

export function PlaylistTable({ columns = {}, sort, onSort, children }: { columns?: PlaylistColumns; sort?: { by: string; dir: 'asc' | 'desc' }; onSort?: (by: string) => void; children: ReactNode }) {
  const head = (by: string, label: string, cls = '') => (
    <button type="button" className={`pl-h ${cls}${sort?.by === by ? ' on' : ''}`} onClick={() => onSort?.(by)} disabled={!onSort} aria-label={`Sort by ${label}`}>
      {label}
      {sort?.by === by && <span aria-hidden="true">{sort.dir === 'asc' ? ' ↑' : ' ↓'}</span>}
    </button>
  );
  return (
    <div className={`pl-table${columns.owner ? ' has-owner' : ''}`} role="table">
      <div className="pl-row pl-header" role="row">
        <span className="pl-h pl-index">#</span>
        {head('name', 'Title', 'pl-title-h')}
        {columns.owner && head('owner', 'Shared by', 'pl-owner-h')}
        {head('date', 'Date added', 'pl-date-h')}
        {head('size', 'Size', 'pl-size-h')}
        <span className="pl-h pl-act" />
      </div>
      {children}
    </div>
  );
}

export function PlaylistRow({
  index,
  thumb,
  title,
  subtitle,
  extra,
  badge,
  owner,
  date,
  size,
  onOpen,
  selectMode,
  selected,
  actions,
  testId,
}: {
  index: number;
  thumb: ReactNode;
  title: string;
  subtitle?: ReactNode;
  /** Date and size, shown under the title on a phone, where those columns are hidden. */
  extra?: string;
  badge?: ReactNode;
  owner?: ReactNode;
  date?: string;
  size?: string;
  onOpen?: () => void;
  selectMode?: boolean;
  selected?: boolean;
  actions?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      className={`pl-row pl-item${selected ? ' selected' : ''}${selectMode ? ' selectable' : ''}`}
      role="row"
      data-testid={testId}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onOpen && (e.preventDefault(), onOpen())}
      tabIndex={onOpen ? 0 : undefined}
    >
      <span className="pl-index" aria-hidden="true">
        {selectMode ? <span className={`pl-check${selected ? ' on' : ''}`}>{selected ? '✓' : ''}</span> : (<><span className="pl-num">{index}</span><span className="pl-open">▶</span></>)}
      </span>
      <span className="pl-title">
        <span className="pl-thumb">{thumb}</span>
        <span className="pl-text">
          <span className="pl-name" title={title}>{title}</span>
          {(subtitle || extra) && <span className="pl-sub">{subtitle}{extra && <span className="pl-extra">{subtitle ? ' · ' : ''}{extra}</span>}</span>}
          {badge}
        </span>
      </span>
      {owner !== undefined && <span className="pl-owner">{owner}</span>}
      <span className="pl-date">{date}</span>
      <span className="pl-size">{size}</span>
      <span className="pl-act" onClick={(e) => e.stopPropagation()}>{actions}</span>
    </div>
  );
}
