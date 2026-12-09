'use client';

import { nameFor, useNames } from '@/lib/app-shell/names';
import { useCallback, useEffect, useState } from 'react';
import {
  RSVP_RESPONSES,
  inviteToEvent,
  listInvites,
  removeInvite,
  rsvpEvent,
  splitNames,
  type CalendarInvite,
  type RsvpResponse,
} from '@/lib/backend/calendar-invites';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const nameOf = nameFor;

const LABEL: Record<RsvpResponse, string> = { accepted: 'Going', tentative: 'Maybe', declined: "Can't go" };

/**
 * Who is invited to an event and what they answered, plus my own answer and a
 * box to invite more people. The backend decides who may invite (the
 * calendar's owner or an editor) and says so if someone may not.
 */
export default function EventInvitesPanel({
  calendarId,
  eventId,
  myDid,
  token,
  canInvite,
}: {
  calendarId: string;
  eventId: string;
  myDid: string;
  token: string;
  /** True for the calendar's owner or an editor; hides the invite box for everyone else. */
  canInvite: boolean;
}) {
  const [invites, setInvites] = useState<CalendarInvite[]>([]);
  useNames(invites.map((i) => i.inviteeDid), token);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [names, setNames] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setInvites(await listInvites(calendarId, eventId, token));
      setError(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setLoaded(true);
    }
  }, [calendarId, eventId, token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(step: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await step();
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const mine = invites.find((i) => i.inviteeDid === myDid);

  return (
    <div data-testid="invites-panel" style={{ marginTop: 12 }}>
      <strong>Guests</strong>
      {error && <div className="auth-msg error" role="alert">{error}</div>}
      {loaded && invites.length === 0 && !error && <p className="oli-hint">No one is invited yet.</p>}

      {mine && (
        <div data-testid="my-rsvp" style={{ display: 'flex', gap: 6, margin: '6px 0', alignItems: 'center' }}>
          <span>You:</span>
          {RSVP_RESPONSES.map((r) => (
            <button
              key={r}
              type="button"
              className={mine.rsvp === r ? 'cal-btn-primary' : 'cal-btn-secondary'}
              aria-pressed={mine.rsvp === r}
              disabled={busy}
              onClick={() => void run(() => rsvpEvent(calendarId, eventId, r, token))}
              data-testid={`rsvp-${r}`}
            >
              {LABEL[r]}
            </button>
          ))}
        </div>
      )}

      <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0' }}>
        {invites.map((i) => (
          <li key={i.inviteeDid} data-testid="invite-row" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ flex: 1 }}>{nameOf(i.inviteeDid)}{i.inviteeDid === myDid ? ' (you)' : ''}</span>
            <span className="oli-role-pill" data-testid="invite-status">{i.rsvp === 'pending' || !i.rsvp ? 'Waiting for reply' : LABEL[i.rsvp as RsvpResponse] ?? i.rsvp}</span>
            {canInvite && i.inviteeDid !== myDid && (
              <button
                type="button"
                className="cal-btn-secondary"
                disabled={busy}
                onClick={() => void run(() => removeInvite(calendarId, eventId, i.inviteeDid!, token))}
                data-testid="invite-remove"
                aria-label={`Remove ${nameOf(i.inviteeDid)}`}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>

      {canInvite && (
        <form
          style={{ display: 'flex', gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            const list = splitNames(names);
            void run(async () => {
              await inviteToEvent(calendarId, eventId, list, token);
              setNames('');
            });
          }}
        >
          <input
            className="oli-input"
            style={{ flex: 1 }}
            value={names}
            onChange={(e) => setNames(e.target.value)}
            placeholder="Invite by username, comma separated"
            aria-label="Invite people"
            data-testid="invite-input"
          />
          <button type="submit" className="cal-btn-secondary" disabled={busy || splitNames(names).length === 0} data-testid="invite-go">
            Invite
          </button>
        </form>
      )}
    </div>
  );
}
