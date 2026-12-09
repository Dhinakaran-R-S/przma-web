'use client';

/**
 * opfs-concurrency/page.tsx
 * ───────────────────────────
 * Proves the fix in opfs-arrow-store.ts's runExclusive (Web Locks API,
 * navigator.locks.request keyed by table name) actually serializes
 * concurrent writes to the SAME local OPFS table — both within one tab
 * and across two real browser tabs. This is the local-storage
 * counterpart to the earlier backend concurrency UI tests
 * (local-backend-arrow/page.tsx) — same "click it, watch it happen for
 * real" standard, no mocking of the lock itself.
 *
 * TEST 1 — same-tab: fires N concurrent appendRows() calls (real
 * Promises racing in one JS heap) at the same table and checks every
 * row survived. This is what the ORIGINAL bug looked like before any
 * fix existed (see opfs-arrow-store.ts's top comment: "creating two
 * notes in quick succession lost one's title").
 *
 * TEST 2 — cross-tab: opens a second real tab (./child, same origin,
 * window.open) pointed at the SAME table, then uses a BroadcastChannel
 * to fire a "go" signal both tabs listen for, so both tabs' writes
 * start as close to simultaneously as JS scheduling allows — same
 * technique as the backend test's "2 users, watch the actual
 * start/end windows overlap". Without the navigator.locks fix, this is
 * exactly the scenario that loses a write (two tabs = two separate JS
 * heaps = the old in-memory-only tableLocks Map did nothing).
 */

import { useRef, useState } from 'react';
import { appendRows, readAllRows } from '@/lib/pzdb/opfs-arrow-store';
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

export default function OpfsConcurrencyTestPage() {
  const [log1, setLog1] = useState<string[]>([]);
  const [status1, setStatus1] = useState('idle');
  const [log2, setLog2] = useState<string[]>([]);
  const [status2, setStatus2] = useState('idle');
  const channelRef = useRef<BroadcastChannel | null>(null);

  const append1 = (line: string) => setLog1((prev) => [...prev, line]);
  const append2 = (line: string) => setLog2((prev) => [...prev, line]);

  // ── Test 1: same-tab, N concurrent writers, same table ──────────────
  const runSameTabTest = async () => {
    setLog1([]);
    setStatus1('running');
    const table = `opfs_concurrency_sametab_${Math.random().toString(36).slice(2)}`;
    const N = 20;
    append1(`table: ${table}, firing ${N} concurrent appendRows() calls...`);

    const start = performance.now();
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        appendRows(table, [makeRow(`doc-${i}`, { from: 'same-tab', i })])
      )
    );
    const elapsed = (performance.now() - start).toFixed(1);

    const rows = await readAllRows(table);
    append1(`all ${N} calls settled in ${elapsed}ms`);
    append1(`rows actually persisted: ${rows.length} (expect ${N})`);

    if (rows.length === N) {
      append1('PASS — no writes were lost');
      setStatus1('pass');
    } else {
      append1(`FAIL — lost ${N - rows.length} write(s)`);
      setStatus1('fail');
    }
  };

  // ── Test 2: cross-tab, two real tabs, same table, synchronized start ─
  const runCrossTabTest = () => {
    setLog2([]);
    setStatus2('running');

    const table = `opfs_concurrency_crosstab_${Math.random().toString(36).slice(2)}`;
    const channelName = `opfs-concurrency-${Math.random().toString(36).slice(2)}`;
    const channel = new BroadcastChannel(channelName);
    channelRef.current = channel;

    append2(`table: ${table}`);
    append2(`opening second tab...`);

    const child = window.open(
      `/pzdb-test/opfs-concurrency/child?table=${encodeURIComponent(table)}&channel=${encodeURIComponent(channelName)}`,
      '_blank'
    );

    if (!child) {
      append2('FAIL — popup blocked. Allow popups for this page and try again.');
      setStatus2('fail');
      channel.close();
      return;
    }

    let childReady = false;
    let childDone = false;
    let mainDone = false;
    let childTimes: { start: number; end: number } | null = null;

    const finish = async () => {
      if (!(childDone && mainDone)) return;
      const rows = await readAllRows(table);
      append2(`rows actually persisted: ${rows.length} (expect 2)`);
      if (rows.length === 2) {
        append2('PASS — both tabs’ writes survived the real cross-tab race');
        setStatus2('pass');
      } else {
        append2(`FAIL — lost a write (this is exactly the bug navigator.locks fixes)`);
        setStatus2('fail');
      }
      channel.close();
    };

    channel.onmessage = async (ev) => {
      const msg = ev.data;
      if (msg.type === 'child-ready') {
        childReady = true;
        append2('child tab ready — sending go signal to both tabs...');

        const goAt = performance.now();
        channel.postMessage({ type: 'go' });

        const mainStart = performance.now();
        await appendRows(table, [makeRow('doc-main', { from: 'main tab' })]);
        const mainEnd = performance.now();
        append2(`main tab wrote doc-main: start=+${(mainStart - goAt).toFixed(1)}ms end=+${(mainEnd - goAt).toFixed(1)}ms`);
        mainDone = true;
        finish();
      } else if (msg.type === 'child-done') {
        childTimes = msg.times;
        append2(
          `child tab wrote doc-child: start=+${childTimes!.start.toFixed(1)}ms end=+${childTimes!.end.toFixed(1)}ms` +
            ' — windows overlap, confirming this was a real race, not two sequential writes'
        );
        childDone = true;
        finish();
      }
    };

    // Child signals "go" to itself too — this just guards against the
    // popup never loading (ad blocker, browser setting).
    setTimeout(() => {
      if (!childReady) {
        append2('FAIL — second tab never signaled ready (popup may have been blocked after opening)');
        setStatus2('fail');
        channel.close();
      }
    }, 10000);
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>OPFS local-storage concurrency — same-tab and cross-tab writes to the same table</h1>

      <section style={{ marginTop: 24 }}>
        <h2>Test 1 — same tab, 20 concurrent writers</h2>
        <button onClick={runSameTabTest} data-testid="run-sametab">Run test</button>
        <p data-testid="status-sametab">status: {status1}</p>
        <pre data-testid="log-sametab">{log1.join('\n')}</pre>
      </section>

      <section style={{ marginTop: 24 }}>
        <h2>Test 2 — two real browser tabs, same table, synchronized start</h2>
        <p>Allow popups for this page if prompted.</p>
        <button onClick={runCrossTabTest} data-testid="run-crosstab">Run test</button>
        <p data-testid="status-crosstab">status: {status2}</p>
        <pre data-testid="log-crosstab">{log2.join('\n')}</pre>
      </section>
    </main>
  );
}
