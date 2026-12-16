'use client';

/** A shared contact or a circle invite, shown inside a message as a card with its buttons. */
import { useState } from 'react';
import { nameFor } from '@/lib/app-shell/names';
import type { Activity } from '@/lib/backend/chat';

export interface CardActions {
  addContact: (did: string) => Promise<void>;
  /** Opens a chat with this person; without it there is no Message button. */
  message?: (did: string) => void;
  /** Answers with what happened: "active" (joined) or "pending" (waiting for approval). */
  join: (inviteCode: string) => Promise<string>;
  /** Opens a circle that was just joined. */
  openCircle?: (circleId: string) => void;
}

export const isCard = (m: Activity): boolean => (m.category === 'contact_card' && !!m.cardDid) || (m.category === 'circle_invite' && !!m.inviteCode);

export default function MessageCard({ message, myDid, actions }: { message: Activity; myDid: string; actions?: CardActions }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [joined, setJoined] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mine = message.direction === 'out' || message.actorDid === myDid;

  async function run(step: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (message.category === 'contact_card') {
    const did = message.cardDid!;
    const nickname = message.cardNickname || nameFor(did);
    return (
      <div className="msg-card" data-testid="contact-card">
        <span className="msg-card-kind">👤 Contact</span>
        <strong>{message.cardName || nickname}</strong>
        <span className="oli-hint">@{nickname}</span>
        {actions && did !== myDid && (
          <span className="msg-card-buttons">
            <button type="button" className="oli-btn oli-btn-sm oli-btn-primary" disabled={busy || !!said} onClick={() => void run(async () => { await actions.addContact(did); setSaid('Added to your contacts.'); })} data-testid="card-add">
              Add contact
            </button>
            {actions.message && (
              <button type="button" className="oli-btn oli-btn-sm" onClick={() => actions.message!(did)} data-testid="card-message">Message</button>
            )}
          </span>
        )}
        {said && <span className="oli-hint" role="status">{said}</span>}
        {error && <span className="oli-hint" role="alert">{error}</span>}
      </div>
    );
  }

  const members = message.inviteMemberCount ?? 0;
  return (
    <div className="msg-card" data-testid="invite-card">
      <span className="msg-card-kind">👥 Circle invite</span>
      <strong>{message.inviteCircleName || 'A circle'}</strong>
      {members > 0 && <span className="oli-hint">{members} {members === 1 ? 'member' : 'members'}</span>}
      {actions && !mine && (
        <span className="msg-card-buttons">
          {joined && message.inviteCircleId && actions.openCircle ? (
            <button type="button" className="oli-btn oli-btn-sm" onClick={() => actions.openCircle!(message.inviteCircleId!)} data-testid="card-open-circle">Open circle</button>
          ) : (
            <button
              type="button"
              className="oli-btn oli-btn-sm oli-btn-primary"
              disabled={busy || !!said}
              onClick={() => void run(async () => {
                const status = await actions.join(message.inviteCode!);
                if (status === 'pending') setSaid('Request sent: waiting for approval.');
                else {
                  setJoined(status);
                  setSaid('You are in this circle.');
                }
              })}
              data-testid="card-join"
            >
              {busy ? 'Joining…' : 'Join'}
            </button>
          )}
        </span>
      )}
      {said && <span className="oli-hint" role="status">{said}</span>}
      {error && <span className="oli-hint" role="alert">{error}</span>}
    </div>
  );
}
