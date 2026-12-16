'use client';

import { nameFor, useNames } from '@/lib/app-shell/names';
import { useCallback, useEffect, useState } from 'react';
import Modal from './Modal';
import Choices from '@/components/app-shell/Choices';
import ColorField from './ColorField';
import { DEFAULT_CHANGED, readDefaultCalendar, saveDefaultCalendar } from '@/lib/calendar/default-calendar';
import {
  SHARE_ROLES,
  archiveCalendar,
  setDefaultCalendar,
  isCalendarOwner,
  listCalendars,
  listShares,
  shareWithCircle,
  shareWithUser,
  unshare,
  updateCalendar,
  type Calendar,
  type CalendarShare,
  type ShareRole,
} from '@/lib/backend/calendar-manage';
import { listMyCircles, type Circle } from '@/lib/backend/circles';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const nameOf = nameFor;

const ROLE_CHOICES = SHARE_ROLES.map((r) => ({ value: r, label: r === 'editor' ? 'Can edit' : 'View only' }));

/**
 * Rename, recolor, archive and share the calendars the person can see. Only a
 * calendar's owner gets the controls; the backend enforces the same rule.
 */
export default function ManageCalendarsModal({
  token,
  onChanged,
  onClose,
}: {
  token: string;
  /** Called after any change so the calendar behind this window refreshes. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [circles, setCircles] = useState<Circle[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setCalendars(await listCalendars(token));
      setError(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setLoaded(true);
    }
  }, [token]);

  useEffect(() => {
    void load();
    // Circles are only for "share with a circle": if they fail to load, the rest still works.
    listMyCircles(token).then(setCircles).catch(() => setCircles([]));
  }, [load, token]);

  /** Runs one change, then refreshes this list and the calendar behind it. */
  const change = useCallback(
    async (step: () => Promise<unknown>) => {
      setError(null);
      try {
        await step();
        await load();
        onChanged();
      } catch (err) {
        setError(message(err));
      }
    },
    [load, onChanged]
  );

  return (
    <Modal title="Manage calendars" onClose={onClose}>
      {error && <p className="cal-notice cal-notice-error" role="alert">⚠ {error}</p>}
      {!loaded && <p>Loading…</p>}
      {loaded && calendars.length === 0 && !error && <p>No calendars yet.</p>}
      <div data-testid="calendar-list" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {calendars.map((c) => (
          <CalendarCard key={c.calendarId} calendar={c} token={token} circles={circles} change={change} />
        ))}
      </div>
    </Modal>
  );
}

function CalendarCard({
  calendar,
  token,
  circles,
  change,
}: {
  calendar: Calendar;
  token: string;
  circles: Circle[];
  change: (step: () => Promise<unknown>) => Promise<void>;
}) {
  const owner = isCalendarOwner(calendar);
  const id = calendar.calendarId!;
  const [name, setName] = useState(calendar.name ?? '');
  const [color, setColor] = useState(calendar.color && /^#[0-9a-fA-F]{6}$/.test(calendar.color) ? calendar.color : '#2b6cb0');
  const [showShares, setShowShares] = useState(false);
  const [mine, setMine] = useState(false); // chosen as the starting calendar for new schedules (this browser)
  useEffect(() => {
    if (owner) return; // my own default is kept by the backend
    const read = () => setMine(readDefaultCalendar() === id);
    read();
    window.addEventListener(DEFAULT_CHANGED, read);
    return () => window.removeEventListener(DEFAULT_CHANGED, read);
  }, [id, owner]);
  const isMine = owner ? !!calendar.isDefault : mine;
  const chooseDefault = () => {
    if (owner) {
      if (isMine) return; // there is always exactly one: choose another calendar to move it
      saveDefaultCalendar(null); // an earlier choice of a shared calendar would hide this one
      window.dispatchEvent(new Event(DEFAULT_CHANGED));
      return void change(() => setDefaultCalendar(id, token));
    }
    saveDefaultCalendar(mine ? null : id);
    window.dispatchEvent(new Event(DEFAULT_CHANGED));
  };
  const changed = name.trim() !== (calendar.name ?? '') || (calendar.color ?? '').toLowerCase() !== color.toLowerCase();

  return (
    <section className="cal-detail" data-testid="calendar-card" style={{ border: '1px solid var(--oli-border, #ddd)', borderRadius: 8, padding: 10 }}>
      {owner ? (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input className="oli-input" style={{ flex: 1 }} value={name} onChange={(e) => setName(e.target.value)} aria-label="Calendar name" data-testid="calendar-name" />
          <button
            className="cal-btn-primary"
            disabled={!changed || !name.trim()}
            onClick={() => void change(() => updateCalendar(id, { name, color }, token))}
            data-testid="calendar-save"
          >
            Save
          </button>
        </div>
      ) : (
        <strong>{calendar.name}</strong>
      )}
      {owner && <ColorField value={color} onChange={setColor} />}
      {calendar.myRole !== 'viewer' && (
        <button
          className="cal-btn-secondary"
          style={{ alignSelf: 'flex-start', marginTop: 6 }}
          aria-pressed={isMine}
          onClick={chooseDefault}
          data-testid="calendar-make-default"
        >
          {isMine ? '✓ Default for new schedules' : 'Make default'}
        </button>
      )}
      <p className="oli-hint">
        {calendar.calendarType}
        {isMine ? ' · starts new schedules' : ''} · you are {calendar.myRole}
        {!owner && ' (only the owner can change this calendar)'}
      </p>

      {owner && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button className="cal-btn-secondary" onClick={() => setShowShares((v) => !v)} aria-expanded={showShares} data-testid="calendar-sharing-toggle">
            {showShares ? 'Hide' : 'Share'}
          </button>
          {!calendar.isDefault && (
            <button
              className="cal-btn-danger"
              onClick={() => window.confirm(`Archive “${calendar.name}”? It will disappear from your calendar.`) && void change(() => archiveCalendar(id, token))}
              data-testid="calendar-archive"
            >
              Archive
            </button>
          )}
        </div>
      )}

      {owner && showShares && <Sharing calendarId={id} token={token} circles={circles} change={change} />}
    </section>
  );
}

function Sharing({
  calendarId,
  token,
  circles,
  change,
}: {
  calendarId: string;
  token: string;
  circles: Circle[];
  change: (step: () => Promise<unknown>) => Promise<void>;
}) {
  const [shares, setShares] = useState<CalendarShare[]>([]);
  useNames(shares.map((s) => (s.targetType === 'circle' ? null : s.target)), token);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState('');
  const [userRole, setUserRole] = useState<ShareRole>('viewer');
  const [circleId, setCircleId] = useState('');
  const [circleRole, setCircleRole] = useState<ShareRole>('viewer');

  const load = useCallback(async () => {
    try {
      setShares(await listShares(calendarId, token));
      setError(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setLoaded(true);
    }
  }, [calendarId, token]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (step: () => Promise<unknown>) => {
    await change(step);
    await load();
  };
  const circleName = (id: string | null | undefined) => circles.find((c) => c.circleId === id)?.name ?? id ?? '';

  return (
    <div data-testid="sharing" style={{ marginTop: 8 }}>
      {error && <p className="cal-notice cal-notice-error" role="alert">⚠ {error}</p>}
      {loaded && shares.length === 0 && <p className="oli-hint">Not shared with anyone.</p>}
      <ul style={{ listStyle: 'none', padding: 0, margin: '4px 0' }}>
        {shares.map((s) => (
          <li key={`${s.targetType}:${s.target}`} data-testid="share-row" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ flex: 1 }}>
              {s.targetType === 'circle' ? `Circle: ${circleName(s.target)}` : nameOf(s.target)} · {s.role}
              {s.status && s.status !== 'active' ? ` (${s.status})` : ''}
            </span>
            <button
              className="cal-btn-secondary"
              onClick={() => void run(() => unshare(calendarId, s.targetType === 'circle' ? { circleId: s.target! } : { userDid: s.target! }, token))}
              data-testid="share-remove"
              aria-label={`Stop sharing with ${s.targetType === 'circle' ? circleName(s.target) : nameOf(s.target)}`}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>

      <form
        style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          const name = who;
          setWho('');
          void run(() => shareWithUser(calendarId, name, userRole, token));
        }}
      >
        <input className="oli-input" style={{ flex: 1 }} value={who} onChange={(e) => setWho(e.target.value)} placeholder="Share with a username" aria-label="Share with a person" data-testid="share-user-input" />
        <Choices label="Their access" hideLabel testId="share-user-role" options={ROLE_CHOICES} value={userRole} onChange={(v) => setUserRole(v as ShareRole)} />
        <button type="submit" className="cal-btn-secondary" disabled={!who.trim()} data-testid="share-user-go">Share</button>
      </form>

      {circles.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
          <Choices label="Share with a circle" testId="share-circle-select" options={circles.map((c) => ({ value: c.circleId!, label: c.name ?? 'Circle' }))} value={circleId} onChange={setCircleId} />
          <Choices label="The circle's access" testId="share-circle-role" options={ROLE_CHOICES} value={circleRole} onChange={(v) => setCircleRole(v as ShareRole)} />
          <button
            className="cal-btn-secondary"
            disabled={!circleId}
            onClick={() => {
              const id = circleId;
              setCircleId('');
              void run(() => shareWithCircle(calendarId, id, circleRole, token));
            }}
            data-testid="share-circle-go"
          >
            Share
          </button>
        </div>
      )}
    </div>
  );
}
