'use client';

import { useState } from 'react';
import { appendRows, readAllRows, readLatestRows, upsertRows } from '@/lib/pzdb/opfs-arrow-store';
import { generateNextRev } from '@/lib/pzdb/schema';
import type { PzdbRow } from '@/lib/pzdb/schema';

const TABLE = `test_table_${Math.random().toString(36).slice(2)}`;

function mkRow(id: string, rev: string, parentRev: string | null, body: object): PzdbRow {
  return {
    id,
    rev,
    revGeneration: Number(rev.split('-')[0]),
    parentRev,
    isDeleted: false,
    seq: null,
    type: null,
    contextRef: null,
    embedding: null,
    body: JSON.stringify(body),
  };
}

export default function PzdbTestPage() {
  const [log, setLog] = useState<string[]>([]);
  const [status, setStatus] = useState('idle');

  const append = (line: string) => setLog((prev) => [...prev, line]);

  const runTest = async () => {
    setLog([]);
    setStatus('running');
    try {
      // ── 1. Empty table reads as [] ──
      const empty = await readAllRows(TABLE);
      append(`1. empty table -> ${empty.length} rows (expect 0)`);
      if (empty.length !== 0) throw new Error('FAIL: expected empty table to read as []');

      // ── 2. Write two rows, read them back ──
      const rev1 = generateNextRev(null);
      const row1 = mkRow('doc-1', rev1, null, { hello: 'world' });
      const row2 = mkRow('doc-2', generateNextRev(null), null, { n: 42 });
      await appendRows(TABLE, [row1, row2]);

      const afterWrite = await readAllRows(TABLE);
      append(`2. after appendRows([row1,row2]) -> ${afterWrite.length} rows (expect 2)`);
      if (afterWrite.length !== 2) throw new Error('FAIL: expected 2 rows after append');

      const found1 = afterWrite.find((r) => r.id === 'doc-1');
      if (!found1) throw new Error('FAIL: doc-1 not found after append');
      const roundTrippedBody = JSON.parse(found1.body);
      append(`   doc-1.body round-trips -> ${JSON.stringify(roundTrippedBody)} (expect {"hello":"world"})`);
      if (roundTrippedBody.hello !== 'world') throw new Error('FAIL: body did not round-trip correctly');

      // ── 3. appendRows is idempotent on same id+rev (no duplicate) ──
      await appendRows(TABLE, [row1]);
      const afterDupe = await readAllRows(TABLE);
      append(`3. re-append same id+rev -> ${afterDupe.length} rows (expect still 2, no duplicate)`);
      if (afterDupe.length !== 2) throw new Error('FAIL: appendRows should not duplicate existing id+rev');

      // ── 4. New revision of doc-1 -> readLatestRows returns only the newest ──
      const rev2 = generateNextRev(rev1);
      const row1v2 = mkRow('doc-1', rev2, rev1, { hello: 'world-v2' });
      await appendRows(TABLE, [row1v2]);

      const latest = await readLatestRows(TABLE);
      const latestDoc1 = latest.find((r) => r.id === 'doc-1');
      append(`4. readLatestRows doc-1.rev -> ${latestDoc1?.rev} (expect ${rev2})`);
      if (latestDoc1?.rev !== rev2) throw new Error('FAIL: readLatestRows did not return newest revision');
      append(`   readLatestRows total -> ${latest.length} rows (expect 2: doc-1 latest + doc-2, not 3)`);
      if (latest.length !== 2) throw new Error('FAIL: readLatestRows should collapse doc-1 to one row');

      // ── 5. Soft delete -> readLatestRows excludes it ──
      const rev3 = generateNextRev(rev2);
      const tombstone = { ...mkRow('doc-1', rev3, rev2, {}), isDeleted: true };
      await appendRows(TABLE, [tombstone]);
      const afterDelete = await readLatestRows(TABLE);
      const doc1StillThere = afterDelete.some((r) => r.id === 'doc-1');
      append(`5. after tombstone -> doc-1 in readLatestRows? ${doc1StillThere} (expect false)`);
      if (doc1StillThere) throw new Error('FAIL: deleted doc should not appear in readLatestRows');

      // ── 6. upsertRows REPLACES (unlike appendRows which skips existing id+rev) ──
      const serverConfirmed: PzdbRow = { ...row2, seq: 999 };
      await upsertRows(TABLE, [serverConfirmed]);
      const afterUpsert = await readAllRows(TABLE);
      const doc2AfterUpsert = afterUpsert.find((r) => r.id === 'doc-2');
      append(`6. after upsertRows(seq=999) -> doc-2.seq -> ${doc2AfterUpsert?.seq} (expect 999)`);
      if (doc2AfterUpsert?.seq !== 999) throw new Error('FAIL: upsertRows should overwrite seq on matching id+rev');

      // ── 7. Persistence survives a fresh read (new "session" against the same OPFS file) ──
      const freshRead = await readAllRows(TABLE);
      append(`7. fresh readAllRows call -> ${freshRead.length} rows (expect 4: doc-1 x2 revs + tombstone + doc-2)`);
      if (freshRead.length !== 4) throw new Error(`FAIL: expected 4 total rows, got ${freshRead.length}`);

      append('ALL PASS');
      setStatus('pass');
    } catch (e) {
      append(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
      setStatus('fail');
    }
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>pzdb opfs-arrow-store.ts — live I/O test</h1>
      <button onClick={runTest} data-testid="run-test">Run test</button>
      <p data-testid="status">status: {status}</p>
      <pre data-testid="log">{log.join('\n')}</pre>
    </main>
  );
}
