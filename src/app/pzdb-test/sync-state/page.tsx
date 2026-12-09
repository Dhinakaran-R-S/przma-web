'use client';

import { useState } from 'react';
import {
  clearPendingWrites,
  enqueuePendingWrite,
  getLastPulledSeq,
  getPendingWrites,
  setLastPulledSeq,
} from '@/lib/pzdb/sync-state';

const TABLE = `test_sync_${Math.random().toString(36).slice(2)}`;

export default function SyncStateTestPage() {
  const [log, setLog] = useState<string[]>([]);
  const [status, setStatus] = useState('idle');
  const append = (line: string) => setLog((prev) => [...prev, line]);

  const runTest = async () => {
    setLog([]);
    setStatus('running');
    try {
      // ── 1. Never-synced table defaults to seq 0 ──
      const initialSeq = await getLastPulledSeq(TABLE);
      append(`1. never-synced getLastPulledSeq -> ${initialSeq} (expect 0)`);
      if (initialSeq !== 0) throw new Error('FAIL: expected default seq 0');

      // ── 2. setLastPulledSeq persists across a fresh call ──
      await setLastPulledSeq(TABLE, 42);
      const afterSet = await getLastPulledSeq(TABLE);
      append(`2. after setLastPulledSeq(42) -> ${afterSet} (expect 42)`);
      if (afterSet !== 42) throw new Error('FAIL: seq did not persist');

      // ── 3. Empty pending queue initially ──
      const emptyPending = await getPendingWrites(TABLE);
      append(`3. initial pending -> ${emptyPending.length} (expect 0)`);
      if (emptyPending.length !== 0) throw new Error('FAIL: expected empty pending queue');

      // ── 4. Enqueue writes ──
      await enqueuePendingWrite(TABLE, { id: 'doc-1', rev: '1-aaa', queuedAt: Date.now() });
      await enqueuePendingWrite(TABLE, { id: 'doc-2', rev: '1-bbb', queuedAt: Date.now() });
      const afterEnqueue = await getPendingWrites(TABLE);
      append(`4. after 2 enqueues -> ${afterEnqueue.length} pending (expect 2)`);
      if (afterEnqueue.length !== 2) throw new Error('FAIL: expected 2 pending writes');

      // ── 5. Dedup: enqueueing the SAME id+rev again does not duplicate ──
      await enqueuePendingWrite(TABLE, { id: 'doc-1', rev: '1-aaa', queuedAt: Date.now() });
      const afterDupeEnqueue = await getPendingWrites(TABLE);
      append(`5. re-enqueue same id+rev -> ${afterDupeEnqueue.length} pending (expect still 2)`);
      if (afterDupeEnqueue.length !== 2) throw new Error('FAIL: enqueuePendingWrite should dedupe');

      // ── 6. clearPendingWrites removes only the confirmed ones ──
      await clearPendingWrites(TABLE, [{ id: 'doc-1', rev: '1-aaa' }]);
      const afterClear = await getPendingWrites(TABLE);
      append(`6. after clearing doc-1 -> ${afterClear.length} pending (expect 1, doc-2 remains)`);
      if (afterClear.length !== 1 || afterClear[0].id !== 'doc-2') {
        throw new Error('FAIL: clearPendingWrites should only remove confirmed entries');
      }

      // ── 7. Everything survives a totally fresh read (new object, same OPFS file) ──
      const freshSeq = await getLastPulledSeq(TABLE);
      const freshPending = await getPendingWrites(TABLE);
      append(`7. fresh reads -> seq=${freshSeq} (expect 42), pending=${freshPending.length} (expect 1)`);
      if (freshSeq !== 42 || freshPending.length !== 1) {
        throw new Error('FAIL: state did not persist across fresh reads');
      }

      append('ALL PASS');
      setStatus('pass');
    } catch (e) {
      append(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
      setStatus('fail');
    }
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>pzdb sync-state.ts — live I/O test</h1>
      <button onClick={runTest} data-testid="run-test">Run test</button>
      <p data-testid="status">status: {status}</p>
      <pre data-testid="log">{log.join('\n')}</pre>
    </main>
  );
}
