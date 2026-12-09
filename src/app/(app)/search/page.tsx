'use client';

import { useState } from 'react';
import EverywhereSearch from '@/components/search/EverywhereSearch';
import SearchContainer from '@/components/search/SearchContainer';
import { useAuth } from '@/lib/app-shell/AuthContext';

export default function SearchRoute() {
  const { session } = useAuth();
  const [deeper, setDeeper] = useState(false);
  if (!session) return null;
  return (
    <div className="oli-content-inner">
      <EverywhereSearch token={session.token} />
      <button className="oli-btn oli-btn-sm" style={{ margin: '12px 15px', alignSelf: 'flex-start' }} onClick={() => setDeeper((v) => !v)} aria-expanded={deeper}>
        {deeper ? 'Hide saved text search' : 'Search text you saved, by meaning'}
      </button>
      {deeper && <SearchContainer token={session.token} />}
    </div>
  );
}
