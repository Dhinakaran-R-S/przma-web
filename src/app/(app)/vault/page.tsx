'use client';

import { useEffect, useState } from 'react';
import VaultContainer from '@/components/vault/VaultContainer';
import StoragePanel from '@/components/vault/StoragePanel';
import { useAuth } from '@/lib/app-shell/AuthContext';
import '@/components/chat/presence.css'; // the tabs

export default function VaultRoute() {
  const { session } = useAuth();
  const [tab, setTab] = useState<'files' | 'storage'>('files');
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('tab') === 'storage') setTab('storage');
  }, []);
  if (!session) return null;
  return (
    <>
      <div className="hub-tabs" role="tablist" aria-label="Files and storage">
        {(['files', 'storage'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={`hub-tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)} data-testid={`vault-${t}`}>
            {t === 'files' ? 'Files' : 'Storage'}
          </button>
        ))}
      </div>
      {tab === 'files' ? <VaultContainer did={session.did} token={session.token} /> : <StoragePanel token={session.token} />}
    </>
  );
}
