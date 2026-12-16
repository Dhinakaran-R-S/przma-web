'use client';

/** The small month beside the grid: shows where you are, which days have something on, and jumps to any day. */
import { useEffect, useMemo, useState } from 'react';
import Icon from '@/components/app-shell/Icon';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export default function MiniMonth({
  selected,
  firstDay,
  locale,
  busyDays,
  onPick,
}: {
  /** yyyy-mm-dd */
  selected: string;
  /** 1 = Monday … 7 = Sunday */
  firstDay: number;
  locale: string;
  busyDays: Set<string>;
  onPick: (day: string) => void;
}) {
  const [month, setMonth] = useState(selected.slice(0, 7));
  useEffect(() => setMonth(selected.slice(0, 7)), [selected]);
  const [y, m] = month.split('-').map(Number);

  const days = useMemo(() => {
    const first = new Date(y, m - 1, 1);
    const lead = (first.getDay() - (firstDay % 7) + 7) % 7;
    return Array.from({ length: 42 }, (_, i) => new Date(y, m - 1, 1 - lead + i));
  }, [y, m, firstDay]);
  const move = (by: number) => setMonth(iso(new Date(y, m - 1 + by, 1)).slice(0, 7));
  const today = iso(new Date());

  return (
    <div className="mini-month" data-testid="mini-month">
      <div className="cal-side-head">
        <h2>{new Date(y, m - 1, 1).toLocaleDateString(locale, { month: 'long', year: 'numeric' })}</h2>
        <button type="button" className="oli-btn-icon" onClick={() => move(-1)} aria-label="Earlier month"><Icon name="chevron-left" size={16} /></button>
        <button type="button" className="oli-btn-icon" onClick={() => move(1)} aria-label="Later month"><Icon name="chevron-right" size={16} /></button>
      </div>
      <div className="mini-month-grid">
        {days.slice(0, 7).map((d) => (
          <span key={d.getDay()} className="mini-month-name" aria-hidden="true">{d.toLocaleDateString(locale, { weekday: 'narrow' })}</span>
        ))}
        {days.map((d) => {
          const key = iso(d);
          return (
            <button
              key={key}
              type="button"
              className={`${d.getMonth() !== m - 1 ? 'is-out' : ''}${key === today ? ' is-today' : ''}${key === selected ? ' is-selected' : ''}${busyDays.has(key) ? ' is-busy' : ''}`}
              aria-label={d.toLocaleDateString(locale, { dateStyle: 'full' })}
              aria-current={key === today ? 'date' : undefined}
              aria-pressed={key === selected}
              onClick={() => onPick(key)}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}
