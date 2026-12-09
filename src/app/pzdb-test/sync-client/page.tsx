'use client';

import { useState } from 'react';
import { appendRows, readAllRows } from '@/lib/pzdb/opfs-arrow-store';
import { enqueuePendingWrite, getLastPulledSeq, getPendingWrites } from '@/lib/pzdb/sync-state';
import { pullChanges, pushChanges, syncOnce } from '@/lib/pzdb/pzdb-sync-client';
import type { PzdbRow } from '@/lib/pzdb/schema';

const TABLE = `synctest_${Math.random().toString(36).slice(2)}`;
const BASE_URL = `/api/mock-pzdb/${encodeURIComponent(TABLE)}`;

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

export default function SyncClientTestPage() {
  const [log, setLog] = useState<string[]>([]);
  const [status, setStatus] = useState('idle');
  const append = (line: string) => setLog((prev) => [...prev, line]);

  const runTest = async () => {
    setLog([]);
    setStatus('running');
    try {
      // ── 1. pushChanges: local pending write reaches the mock server via real HTTP ──
      const rowA = makeRow('doc-a', { hello: 'from local device' });
      await appendRows(TABLE, [rowA]);
      await enqueuePendingWrite(TABLE, { id: rowA.id, rev: rowA.rev, queuedAt: Date.now() });

      await pushChanges(TABLE, BASE_URL);

      const revsDiffCheck = await fetch(`${BASE_URL}/_revs_diff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [rowA.id]: [rowA.rev] }),
      }).then((r) => r.json());
      append(`1. after pushChanges, server _revs_diff for doc-a -> ${JSON.stringify(revsDiffCheck)} (expect {})`);
      if (Object.keys(revsDiffCheck).length !== 0) {
        throw new Error('FAIL: server should already have doc-a after pushChanges');
      }

      const pendingAfterPush = await getPendingWrites(TABLE);
      append(`   pending queue after push -> ${pendingAfterPush.length} entries (expect 0)`);
      if (pendingAfterPush.length !== 0) throw new Error('FAIL: pending queue should be cleared after successful push');

      // ── 2. pullChanges: a doc pushed directly by a "different device" arrives locally ──
      const rowB_id = 'doc-b';
      const rowB_rev = '1-remotehash123';
      await fetch(`${BASE_URL}/_bulk_docs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          new_edits: false,
          docs: [
            {
              _id: rowB_id,
              _rev: rowB_rev,
              _revisions: { start: 1, ids: ['remotehash123'] },
              hello: 'from remote device',
            },
          ],
        }),
      });

      await pullChanges(TABLE, BASE_URL);
      const localRows1 = await readAllRows(TABLE);
      const pulled = localRows1.find((r) => r.id === rowB_id);
      append(`2. after pullChanges, local store has doc-b -> ${pulled ? JSON.stringify(pulled.body) : 'MISSING'}`);
      if (!pulled) throw new Error('FAIL: doc-b pushed by "another device" should appear locally after pullChanges');
      if (JSON.parse(pulled.body).hello !== 'from remote device') {
        throw new Error('FAIL: pulled doc-b body does not match what was pushed remotely');
      }

      const seqAfterFirstPull = await getLastPulledSeq(TABLE);
      append(`   lastPulledSeq after first pull -> ${seqAfterFirstPull}`);

      // ── 3. pullChanges again with nothing new: cursor stays put, no duplicate work ──
      await pullChanges(TABLE, BASE_URL);
      const seqAfterSecondPull = await getLastPulledSeq(TABLE);
      append(`3. lastPulledSeq after second (empty) pull -> ${seqAfterSecondPull} (expect unchanged: ${seqAfterSecondPull === seqAfterFirstPull})`);
      if (seqAfterSecondPull !== seqAfterFirstPull) {
        throw new Error('FAIL: pulling with nothing new should not advance the cursor');
      }

      // ── 4. syncOnce: push local doc-c AND pull remote doc-d in one call ──
      const rowC = makeRow('doc-c', { from: 'local via syncOnce' });
      await appendRows(TABLE, [rowC]);
      await enqueuePendingWrite(TABLE, { id: rowC.id, rev: rowC.rev, queuedAt: Date.now() });

      await fetch(`${BASE_URL}/_bulk_docs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          new_edits: false,
          docs: [
            {
              _id: 'doc-d',
              _rev: '1-remotehash456',
              _revisions: { start: 1, ids: ['remotehash456'] },
              from: 'remote via syncOnce',
            },
          ],
        }),
      });

      await syncOnce(TABLE, BASE_URL);

      const revsDiffCheckC = await fetch(`${BASE_URL}/_revs_diff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [rowC.id]: [rowC.rev] }),
      }).then((r) => r.json());
      const localRows2 = await readAllRows(TABLE);
      const pulledD = localRows2.find((r) => r.id === 'doc-d');

      append(
        `4. syncOnce -> server has doc-c: ${Object.keys(revsDiffCheckC).length === 0}, ` +
          `local has doc-d: ${Boolean(pulledD)}`
      );
      if (Object.keys(revsDiffCheckC).length !== 0) throw new Error('FAIL: syncOnce should have pushed doc-c to the server');
      if (!pulledD) throw new Error('FAIL: syncOnce should have pulled doc-d from the server');

      append('ALL PASS');
      setStatus('pass');
    } catch (e) {
      append(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
      setStatus('fail');
    }
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>pzdb-sync-client.ts — live push/pull I/O test against in-memory mock server</h1>
      <button onClick={runTest} data-testid="run-test">Run test</button>
      <p data-testid="status">status: {status}</p>
      <pre data-testid="log">{log.join('\n')}</pre>
    </main>
  );
}
