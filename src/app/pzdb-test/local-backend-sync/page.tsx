'use client';

/**
 * local-backend-sync/page.tsx
 * ─────────────────────────────
 * Runs the REAL, unmodified pushChanges/pullChanges/syncOnce from
 * pzdb-sync-client.ts against the local SQLite+ADBC backend
 * (przma-couchdb-backend clone, localhost:4200) — not the in-memory
 * mock (/api/mock-pzdb, see ../sync-client/page.tsx) and not the
 * remote przma_dev server .env.local already points NEXT_PUBLIC_PRZMA_API_URL
 * at for other features. No sync-client code is touched here, same
 * standard as every other test this session.
 *
 * Talks to the backend DIRECTLY (http://localhost:4200), same pattern
 * arrow-files-client.ts already uses, instead of going through
 * endpoints.ts's pzdbSyncBaseUrl()/the /api/przma-proxy rewrite —
 * that rewrite's destination is fixed by NEXT_PUBLIC_PRZMA_API_URL at
 * Next.js startup, and this repo's .env.local already points it at
 * the remote server for other, working features. Repointing it would
 * break those. Direct cross-origin fetch works here because the
 * local backend clone has a dev-only permissive CORS plug (DevCors,
 * config :przma, :dev_cors, true, dev.exs only).
 *
 * STATUS: the backend's PzdbSyncController exists in the local clone
 * but is NOT YET wired into its router.ex (separate, backend-only
 * follow-up — out of scope for this change, which is frontend-only).
 * Until that's done, every call below will fail with a 404, same as
 * any other route that doesn't exist yet. This page is the frontend
 * half, ready to go the moment that routing lands.
 */

import { useState } from 'react';
import { appendRows, readAllRows } from '@/lib/pzdb/opfs-arrow-store';
import { enqueuePendingWrite, getPendingWrites } from '@/lib/pzdb/sync-state';
import { pullChanges, pushChanges, syncOnce } from '@/lib/pzdb/pzdb-sync-client';
import type { PzdbRow } from '@/lib/pzdb/schema';

const LOCAL_BACKEND_ORIGIN = 'http://localhost:4200';

// Mirrors endpoints.ts's pzdbSyncBaseUrl()'s real-mode naming
// (`${vault}__${table}`) so the eventual router.ex wiring lines up
// with what's already documented there as the target shape.
function localBaseUrl(vault: string, table: string): string {
  return `${LOCAL_BACKEND_ORIGIN}/api/v1/pzdb/${encodeURIComponent(`${vault}__${table}`)}`;
}

// Mock auth (PRZMAWeb.Plugs.MockDidAuth, dev-only) accepts any Bearer
// token and assigns a fixed test identity — no real Keycloak login
// needed for this local clone.
const MOCK_TOKEN = 'local-dev-mock-token';

const TABLE = `localsynctest_${Math.random().toString(36).slice(2)}`;
const BASE_URL = localBaseUrl('vault', TABLE);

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

export default function LocalBackendSyncTestPage() {
  const [log, setLog] = useState<string[]>([]);
  const [status, setStatus] = useState('idle');
  const append = (line: string) => setLog((prev) => [...prev, line]);

  const runTest = async () => {
    setLog([]);
    setStatus('running');
    append(`target: ${BASE_URL}`);
    try {
      const rowA = makeRow('doc-a', { hello: 'from local device' });
      await appendRows(TABLE, [rowA]);
      await enqueuePendingWrite(TABLE, { id: rowA.id, rev: rowA.rev, queuedAt: Date.now() });

      await pushChanges(TABLE, BASE_URL, MOCK_TOKEN);
      append('1. pushChanges completed without throwing');

      const pendingAfterPush = await getPendingWrites(TABLE);
      append(`   pending queue after push -> ${pendingAfterPush.length} entries (expect 0)`);
      if (pendingAfterPush.length !== 0) {
        throw new Error('FAIL: pending queue should be cleared after successful push');
      }

      await pullChanges(TABLE, BASE_URL, MOCK_TOKEN);
      const localRows = await readAllRows(TABLE);
      append(`2. pullChanges completed, local store now has ${localRows.length} row(s) for this table`);

      const rowB = makeRow('doc-b', { from: 'local via syncOnce' });
      await appendRows(TABLE, [rowB]);
      await enqueuePendingWrite(TABLE, { id: rowB.id, rev: rowB.rev, queuedAt: Date.now() });
      await syncOnce(TABLE, BASE_URL, MOCK_TOKEN);
      append('3. syncOnce completed without throwing');

      append('ALL PASS — real local backend accepted push/pull via the unmodified sync client');
      setStatus('pass');
    } catch (e) {
      append(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
      append(
        'If this is a 404: the backend route for PzdbSyncController is not wired into ' +
          "router.ex yet in the local clone — that's a separate backend task, not a " +
          'frontend bug. Everything above this line exercised real frontend code ' +
          '(pzdb-sync-client.ts, opfs-arrow-store.ts, sync-state.ts) against a real HTTP target.'
      );
      setStatus('fail');
    }
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>pzdb-sync-client.ts — live push/pull I/O test against the LOCAL SQLite+ADBC backend</h1>
      <p>table: {TABLE}</p>
      <button onClick={runTest} data-testid="run-test">Run test</button>
      <p data-testid="status">status: {status}</p>
      <pre data-testid="log">{log.join('\n')}</pre>
    </main>
  );
}
