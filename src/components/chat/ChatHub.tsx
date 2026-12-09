'use client';

/**
 * The Chats section: conversations, the people I chat with, and my chat privacy,
 * in one place. (Backend: chat_types / chat_extra_types, social_types, presence_types.)
 */
import ChatContainer from './ChatContainer';
import PeopleContainer from '@/components/people/PeopleContainer';
import ChatSettings from '@/components/settings/ChatSettings';
import './presence.css';

export const HUB_VIEWS = [
  { id: 'chats', label: 'Chats', about: 'Messages with people and circles' },
  { id: 'contacts', label: 'Contacts', about: 'Your people, who is online, and finding someone' },
  { id: 'privacy', label: 'Privacy & devices', about: 'Who sees you, your plan’s limits and your devices' },
] as const;

export type HubView = (typeof HUB_VIEWS)[number]['id'];

export const toHubView = (value: string | null | undefined): HubView => HUB_VIEWS.find((v) => v.id === value)?.id ?? 'chats';

export default function ChatHub({
  did,
  token,
  view,
  onView,
  onMessage,
  startWith,
  onOpenCircle,
  peopleTab,
}: {
  did: string;
  token: string;
  view: HubView;
  onView: (view: HubView) => void;
  /** Opens a conversation with this username. */
  onMessage: (who: string) => void;
  startWith?: string;
  onOpenCircle?: (circleId: string) => void;
  /** Opens the Contacts view on this tab (e.g. "requests"). */
  peopleTab?: string | null;
}) {
  const head = (
    <>
      <div className="oli-screen-head">
        <h1>Chats</h1>
        <p>{HUB_VIEWS.find((v) => v.id === view)?.about}</p>
      </div>
      <div className="hub-tabs" role="tablist" aria-label="Chats">
        {HUB_VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={view === v.id}
            className={`hub-tab${view === v.id ? ' active' : ''}`}
            onClick={() => onView(v.id)}
            data-testid={`hub-${v.id}`}
          >
            {v.label}
          </button>
        ))}
      </div>
    </>
  );

  if (view === 'contacts') return <PeopleContainer did={did} token={token} onMessage={onMessage} head={head} initialTab={peopleTab} />;
  if (view === 'privacy') {
    return (
      <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflowY: 'auto' }}>
        {head}
        <div style={{ paddingTop: 12 }}>
          <ChatSettings token={token} />
        </div>
      </div>
    );
  }
  return <ChatContainer did={did} token={token} startWith={startWith} head={head} onOpenCircle={onOpenCircle} />;
}
