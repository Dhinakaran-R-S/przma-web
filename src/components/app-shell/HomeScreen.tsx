'use client';

import { useState } from 'react';
import Icon, { IconName } from './Icon';

const CATEGORIES: { title: string; icon: IconName }[] = [
  { title: 'LIVE FULLY', icon: 'star' },
  { title: 'INQUIRE', icon: 'circle-dot' },
  { title: 'GROUND', icon: 'diamond' },
  { title: 'HABIT', icon: 'seedling' },
  { title: 'TRANSFORM', icon: 'gem' },
];

const MORNING_RITUALS = [
  { id: 1, title: 'Theta declarations', description: 'Speak identity declarations while still in the hypnopompic window.', time: '2 min' },
  { id: 2, title: 'Source connection', description: "Close your eyes, notice the awareness that's aware.", time: '3 min' },
  { id: 3, title: 'Filter status check', description: 'Scan each of the seven filters — which feel cleared? which feel fogged?', time: '2 min' },
  { id: 4, title: 'Daily intention', description: 'Declare one genuine movement today, not busy work.', time: '2 min' },
  { id: 5, title: 'RAS Activation', description: 'Name 3 things you intend to notice today — evidence of movement.', time: '2 min' },
  { id: 6, title: 'Visualization', description: 'Enter your vault. Feel your intended outcome as already real.', time: '2 min' },
];

export default function HomeScreen() {
  const [activeCat, setActiveCat] = useState('LIVE FULLY');
  const [ritualOpen, setRitualOpen] = useState(false);
  const [period, setPeriod] = useState<'Morning' | 'Evening'>('Morning');
  const [completed, setCompleted] = useState<Set<number>>(new Set());

  const toggleRitual = (id: number) =>
    setCompleted((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  return (
    <div className="oli-content-inner">
      {/* Ritual categories */}
      <div className="oli-ritual-row">
        {CATEGORIES.map((cat) => {
          const active = activeCat === cat.title;
          return (
            <button
              key={cat.title}
              className={`oli-ritual-card${active ? ' active' : ''}`}
              onClick={() => setActiveCat(cat.title)}
            >
              <span className="oli-ritual-icon"><Icon name={cat.icon} size={14} /></span>
              <span className="oli-ritual-label">{cat.title}</span>
            </button>
          );
        })}
      </div>

      {/* Morning ritual */}
      <div className="oli-section">
        <button className="oli-section-head" onClick={() => setRitualOpen((o) => !o)}>
          <span className="oli-section-title">{period === 'Morning' ? 'Morning Ritual' : 'Evening Ritual'}</span>
          <span className="oli-section-progress">
            {completed.size}/{MORNING_RITUALS.length} complete
            <Icon name={ritualOpen ? 'chevron-down' : 'chevron-up'} size={12} color="#b68a4b" />
          </span>
        </button>

        {ritualOpen && (
          <>
            <div className="oli-tabs2">
              <button className={`oli-tab2${period === 'Morning' ? ' active' : ''}`} onClick={() => setPeriod('Morning')}>☀ Morning</button>
              <button className={`oli-tab2${period === 'Evening' ? ' active' : ''}`} onClick={() => setPeriod('Evening')}>◐ Evening</button>
            </div>

            <div className="oli-ritual-list">
              {MORNING_RITUALS.map((item) => {
                const done = completed.has(item.id);
                return (
                  <div
                    key={item.id}
                    className={`oli-ritual-item${done ? ' done' : ''}`}
                    onClick={() => toggleRitual(item.id)}
                  >
                    <span className="oli-num-circle">{item.id}</span>
                    <div className="oli-ritual-body">
                      <div className="oli-ritual-name">{item.title}</div>
                      <div className="oli-ritual-desc">{item.description}</div>
                    </div>
                    <span className="oli-ritual-time">{item.time}</span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
