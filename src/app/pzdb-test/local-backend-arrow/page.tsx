'use client';

import { useState } from 'react';
import { listFilesAsArrow, writeSpikeRecord, type ArrowFileRecord } from '@/lib/pzdb/arrow-files-client';

/**
 * Real-app test page for the local ADBC+SQLite backend
 * (przma-couchdb-backend/przma_backend, localhost:4200) — not a
 * standalone HTML file, not a mock. Runs in this actual Next.js app,
 * through the actual arrow-files-client.ts module, the same way any
 * other screen in this app would call it.
 *
 * File UPLOAD still goes through the real GraphQL multipart mutation
 * directly here (same shape confirmed working via curl earlier this
 * session) since arrow-files-client.ts's writeSpikeRecord targets the
 * spike JSON-write route, not the real upload_file mutation — kept
 * separate on purpose, matching the backend's own real-vs-spike split.
 */

const BACKEND = 'http://localhost:4200';

export default function LocalBackendArrowPage() {
  const [log, setLog] = useState<string[]>([]);
  const [records, setRecords] = useState<ArrowFileRecord[]>([]);
  const [file, setFile] = useState<File | null>(null);

  const append = (line: string) => setLog((prev) => [...prev, line]);

  const doUpload = async () => {
    if (!file) {
      append('Pick a file first.');
      return;
    }
    const form = new FormData();
    form.append(
      'query',
      'mutation($file: Upload!){ upload_file(file:$file){ file_id content_cas space commons } }'
    );
    form.append('variables', JSON.stringify({ file: '0' }));
    form.append('0', file);

    append(`Uploading "${file.name}" (${file.size} bytes) via the real upload_file mutation...`);
    const res = await fetch(`${BACKEND}/api/graphql`, { method: 'POST', body: form });
    const json = await res.json();
    append('Response: ' + JSON.stringify(json));
  };

  const doWriteSpikeRecord = async () => {
    const result = await writeSpikeRecord('did:przma:kc_test2', {
      id: `from-real-page-${Date.now()}`,
      note: 'written from the actual Next.js app via arrow-files-client.ts',
    });
    append(`writeSpikeRecord -> status ${result.status}, ok=${result.ok}`);
  };

  // Real concurrent writes, from this real page, through the real
  // writeSpikeRecord() — same claim tested earlier via throwaway
  // scripts, now runnable live in the actual app.
  const doConcurrentSameUser = async () => {
    const N = 20;
    append(`Firing ${N} concurrent writes to the SAME user (did:przma:kc_test2)...`);
    const start = performance.now();
    const results = await Promise.all(
      Array.from({ length: N }, (_, n) =>
        writeSpikeRecord('did:przma:kc_test2', { id: `same-user-${Date.now()}-${n}`, n })
      )
    );
    const elapsed = Math.round(performance.now() - start);
    const okCount = results.filter((r) => r.ok).length;
    append(`Same user: ${okCount}/${N} succeeded in ${elapsed}ms (writes serialize — this app's own write lock)`);
  };

  // Same user, TWO DIFFERENT TABLES, concurrently. The lock key
  // (SqliteDbName.from_did) has no table name in it — so this should
  // serialize the same way same-table writes do, since both tables
  // live in the same per-user SQLite FILE, and SQLite's own write
  // lock is file-level, not table-level, regardless of what this
  // adapter does on top of it.
  const doConcurrentDifferentTables = async () => {
    const N = 20;
    append(`Firing ${N} concurrent writes, SAME user, split across 2 DIFFERENT tables...`);
    const start = performance.now();
    const results = await Promise.all(
      Array.from({ length: N }, (_, n) =>
        writeSpikeRecord(
          'did:przma:kc_test2',
          { id: `table-split-${Date.now()}-${n}`, n },
          n % 2 === 0 ? 'adbc_test' : 'other_test_table'
        )
      )
    );
    const elapsed = Math.round(performance.now() - start);
    const okCount = results.filter((r) => r.ok).length;
    append(
      `Same user, 2 tables: ${okCount}/${N} succeeded in ${elapsed}ms — compare this to the "same user, same table" number above`
    );
  };

  const doConcurrentDifferentUsers = async () => {
    const N = 20;
    append(`Firing ${N} concurrent writes across ${N} DIFFERENT users...`);
    const start = performance.now();
    const results = await Promise.all(
      Array.from({ length: N }, (_, n) =>
        writeSpikeRecord(`did:przma:browser_test_user_${n}`, { id: `diff-user-${Date.now()}`, n })
      )
    );
    const elapsed = Math.round(performance.now() - start);
    const okCount = results.filter((r) => r.ok).length;
    append(`${N} different users: ${okCount}/${N} succeeded in ${elapsed}ms (no cross-user lock contention)`);
  };

  // Exactly 2 users, with each one's own start/end timestamp logged
  // individually (not just an aggregate count) — so you can see with
  // your own eyes whether their execution windows actually OVERLAP in
  // time, which is the real definition of "simultaneous" vs just
  // "requested together."
  const doTwoUsersSimultaneous = async () => {
    append('--- 2 different users, firing both writes at the same instant ---');
    const t0 = performance.now();
    const rel = (t: number) => (t - t0).toFixed(1);

    const userA = async () => {
      const startedAt = performance.now();
      append(`User A: request sent at t=${rel(startedAt)}ms`);
      const result = await writeSpikeRecord('did:przma:sim_user_A', { id: `simA-${Date.now()}` });
      const endedAt = performance.now();
      append(`User A: response received at t=${rel(endedAt)}ms (ok=${result.ok}) — window [${rel(startedAt)}, ${rel(endedAt)}]ms`);
    };

    const userB = async () => {
      const startedAt = performance.now();
      append(`User B: request sent at t=${rel(startedAt)}ms`);
      const result = await writeSpikeRecord('did:przma:sim_user_B', { id: `simB-${Date.now()}` });
      const endedAt = performance.now();
      append(`User B: response received at t=${rel(endedAt)}ms (ok=${result.ok}) — window [${rel(startedAt)}, ${rel(endedAt)}]ms`);
    };

    await Promise.all([userA(), userB()]);
    append('If both windows above overlap in time, the writes were genuinely simultaneous, not just requested together.');
  };

  const doListAsArrow = async () => {
    append('Calling the real listFilesAsArrow() from arrow-files-client.ts...');
    try {
      const rows = await listFilesAsArrow();
      setRecords(rows);
      append(`Decoded ${rows.length} record(s) from real Arrow IPC bytes.`);
    } catch (e) {
      append('ERROR: ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  return (
    <main style={{ padding: 24, fontFamily: 'system-ui, sans-serif', maxWidth: 800 }}>
      <h1>Local ADBC+SQLite backend — real app test</h1>
      <p style={{ color: '#666', fontSize: 13 }}>
        Running inside this actual Next.js app, calling the real <code>arrow-files-client.ts</code>{' '}
        module and the real GraphQL upload mutation — against <code>{BACKEND}</code>.
      </p>

      <section style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 15 }}>1. Upload a real file</h2>
        <input
          type="file"
          data-testid="file-input"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <button onClick={doUpload} data-testid="upload-btn" style={{ marginLeft: 8 }}>
          Upload via real upload_file mutation
        </button>
      </section>

      <section style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 15 }}>2. Write via the real writeSpikeRecord()</h2>
        <button onClick={doWriteSpikeRecord} data-testid="write-btn">
          writeSpikeRecord()
        </button>
      </section>

      <section style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 15 }}>2b. Multiple simultaneous writes</h2>
        <button onClick={doConcurrentSameUser} data-testid="concurrent-same-btn">
          20 concurrent writes, SAME user
        </button>
        <button onClick={doConcurrentDifferentUsers} data-testid="concurrent-diff-btn" style={{ marginLeft: 8 }}>
          20 concurrent writes, 20 DIFFERENT users
        </button>
        <button onClick={doConcurrentDifferentTables} data-testid="concurrent-tables-btn" style={{ marginLeft: 8 }}>
          20 concurrent writes, SAME user, 2 DIFFERENT tables
        </button>
        <br />
        <button onClick={doTwoUsersSimultaneous} data-testid="two-users-btn" style={{ marginTop: 8 }}>
          2 users, watch the actual start/end windows overlap
        </button>
      </section>

      <section style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 15 }}>3. Read via the real listFilesAsArrow()</h2>
        <button onClick={doListAsArrow} data-testid="list-btn">
          listFilesAsArrow()
        </button>

        {records.length > 0 && (
          <table style={{ marginTop: 12, borderCollapse: 'collapse', width: '100%' }} data-testid="results-table">
            <thead>
              <tr>
                {['id', 'name', 'mimeType', 'sizeBytes', 'contentCas'].map((h) => (
                  <th key={h} style={{ border: '1px solid #ccc', padding: '4px 8px', fontSize: 12, textAlign: 'left' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={r.id}>
                  <td style={td}>{r.id}</td>
                  <td style={td}>{r.name ?? ''}</td>
                  <td style={td}>{r.mimeType ?? ''}</td>
                  <td style={td}>{r.sizeBytes ?? ''}</td>
                  <td style={td}>{(r.contentCas ?? '').slice(0, 16)}...</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section style={{ marginTop: 24 }}>
        <h2 style={{ fontSize: 15 }}>Log</h2>
        <pre data-testid="log" style={{ background: '#111', color: '#0f0', padding: 12, fontSize: 12, whiteSpace: 'pre-wrap' }}>
          {log.join('\n')}
        </pre>
      </section>
    </main>
  );
}

const td: React.CSSProperties = { border: '1px solid #ccc', padding: '4px 8px', fontSize: 12 };
