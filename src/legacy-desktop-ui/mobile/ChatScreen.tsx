import { useState } from 'react';
import Messages from '../Messages';
import Icon from './Icon';

export default function ChatScreen({
  userDid,
}: {
  userDid: string;
}) {
  const [view, setView] = useState<'inbox' | 'outbox'>('inbox');

  return (
    <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div className="oli-screen-head">
        <h1>Inbox</h1>
        <p>Received & published activities</p>
      </div>

      <div className="oli-chat-toggle">
        <button className={view === 'inbox' ? 'active' : ''} onClick={() => setView('inbox')}>
          <Icon name="inbox" size={15} /> Inbox
        </button>
        <button className={view === 'outbox' ? 'active' : ''} onClick={() => setView('outbox')}>
          <Icon name="outbox" size={15} /> Outbox
        </button>
      </div>

      <div className="oli-chat-body">
        {view === 'inbox' ? (
          <Messages view="inbox" userDid={userDid} />
        ) : (
          <Messages view="outbox" userDid={userDid} />
        )}
      </div>
    </div>
  );
}
