'use client';

/**
 * Companion tab for ../page.tsx's cross-tab test. Opened via window.open
 * with ?table=&channel= params. Waits for the "go" BroadcastChannel
 * message from the opener (so both tabs' writes start as close to
 * simultaneously as JS scheduling allows, matching the opener's own
 * write), writes one row, reports its start/end timestamps back, then
 * closes itself.
 */

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { appendRows } from '@/lib/pzdb/opfs-arrow-store';
import type { PzdbRow } from '@/lib/pzdb/schema';

function makeRow(id: string, body: unknown): PzdbRow {
  return {
    id,
    rev: '1-' + Math.random().toString(16).slice(2).padEnd(8, '0'),
    revGeneration: 1,
    parentRev: null,
    isDeleted: false,
    seq: null,
    type: 'TestDoc',
    contextRef: null,
    embedding: null,
    body: JSON.stringify(body),
  };
}

function ChildInner() {
  const params = useSearchParams();
  const table = params.get('table') ?? '';
  const channelName = params.get('channel') ?? '';
  const [state, setState] = useState('connecting');

  useEffect(() => {
    if (!table || !channelName) return;
    const channel = new BroadcastChannel(channelName);

    channel.onmessage = async (ev) => {
      if (ev.data?.type !== 'go') return;
      const goAt = performance.now();
      setState('writing');

      const start = performance.now();
      await appendRows(table, [makeRow('doc-child', { from: 'child tab' })]);
      const end = performance.now();

      channel.postMessage({
        type: 'child-done',
        times: { start: start - goAt, end: end - goAt },
      });
      setState('done — this tab will close shortly');
      channel.close();
      setTimeout(() => window.close(), 1500);
    };

    channel.postMessage({ type: 'child-ready' });
    setState('ready, waiting for go signal...');

    return () => channel.close();
  }, [table, channelName]);

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>child tab</h1>
      <p>table: {table}</p>
      <p>state: {state}</p>
    </main>
  );
}

export default function ChildPage() {
  return (
    <Suspense fallback={null}>
      <ChildInner />
    </Suspense>
  );
}
