import { presenceLabel } from '@/lib/backend/chat-extra';
import type { PresenceInfo } from '@/lib/backend/chat-channel';
import './presence.css';

export const isOnline = (p: PresenceInfo | null | undefined): boolean => !!p && p.visible && p.online;

/** The green dot on a person's avatar. Nothing is drawn for someone offline or private. */
export function OnlineDot({ presence }: { presence: PresenceInfo | null | undefined }) {
  if (!isOnline(presence)) return null;
  return <span className="presence-dot" role="img" aria-label="online" title="online" data-testid="online-dot" />;
}

/** "online" / "last seen …", or nothing when the person does not share it. */
export function PresenceText({ presence, testId = 'presence-text' }: { presence: PresenceInfo | null | undefined; testId?: string }) {
  const label = presenceLabel(presence ?? null);
  if (!label) return null;
  return (
    <span className={`presence-text${isOnline(presence) ? ' online' : ''}`} data-testid={testId}>
      {label}
    </span>
  );
}

/** Said wherever statuses are listed, so a blank one does not look like a fault. */
export const PRESENCE_RULE = 'You see someone’s status once they have added you as a contact or have a chat with you.';
