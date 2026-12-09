'use client';

import { useState } from 'react';
import {
  deleteDocument,
  pullDocuments,
  pushDocuments,
  readDocuments,
  syncNow,
  writeDocument,
} from '@/lib/pzdb/pzdb-resolver';

const VAULT = `resolver_test_${Math.random().toString(36).slice(2)}`;
const ADDRESS = `pzdb://${VAULT}/notes`;

export default function ResolverTestPage() {
  const [log, setLog] = useState<string[]>([]);
  const [status, setStatus] = useState('idle');
  const append = (line: string) => setLog((prev) => [...prev, line]);

  const runTest = async () => {
    setLog([]);
    setStatus('running');
    try {
      // ── 1. writeDocument with a PLAIN STRING @context — stored as-is, no registry ──
      const w1 = await writeDocument(ADDRESS, 'note-1', {
        type: 'Note',
        '@context': 'https://www.w3.org/ns/activitystreams',
        content: 'hello from resolver test',
      });
      append(`1. writeDocument(note-1, plain @context) -> rev ${w1.rev}`);

      // ── 2. writeDocument with an INLINE OBJECT @context — goes through namespace-registry ──
      const w2 = await writeDocument(ADDRESS, 'note-2', {
        type: 'Note',
        '@context': { '@vocab': 'https://example.org/vocab#' },
        content: 'has an inline context',
      });
      append(`2. writeDocument(note-2, inline @context object) -> rev ${w2.rev}`);

      // ── 3. readDocuments: both come back with @context correctly reconstructed ──
      const docs = await readDocuments(ADDRESS);
      append(`3. readDocuments -> ${docs.length} docs`);
      const note1 = docs.find((d) => d.id === 'note-1');
      const note2 = docs.find((d) => d.id === 'note-2');
      if (!note1 || note1['@context'] !== 'https://www.w3.org/ns/activitystreams') {
        throw new Error('FAIL: note-1 should round-trip its plain-string @context unchanged');
      }
      append(`   note-1 @context -> ${JSON.stringify(note1['@context'])} (plain passthrough)`);
      if (!note2 || typeof note2['@context'] !== 'object') {
        throw new Error('FAIL: note-2 should resolve its @context back to the real inline object');
      }
      append(`   note-2 @context -> ${JSON.stringify(note2['@context'])} (resolved via namespace-registry)`);

      // ── 4. deleteDocument: soft-delete, then confirm it's excluded from readDocuments ──
      const del = await deleteDocument(ADDRESS, 'note-1', w1.rev);
      append(`4. deleteDocument(note-1) -> tombstone rev ${del.rev}`);
      const docsAfterDelete = await readDocuments(ADDRESS);
      const stillThere = docsAfterDelete.find((d) => d.id === 'note-1');
      append(`   note-1 present after delete: ${Boolean(stillThere)} (expect false)`);
      if (stillThere) throw new Error('FAIL: deleted doc should not appear in readDocuments');

      // ── 5. pushDocuments: local pending writes actually reach the mock server ──
      await pushDocuments(ADDRESS);
      const revsDiffCheck = await fetch(
        `/api/mock-pzdb/${encodeURIComponent(VAULT + '__notes')}/_revs_diff`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 'note-2': [w2.rev] }),
        }
      ).then((r) => r.json());
      append(`5. pushDocuments -> server _revs_diff for note-2 = ${JSON.stringify(revsDiffCheck)} (expect {})`);
      if (Object.keys(revsDiffCheck).length !== 0) {
        throw new Error('FAIL: pushDocuments should have delivered note-2 to the mock server');
      }

      // ── 6. pullDocuments: a doc written by "another device" arrives via readDocuments ──
      await fetch(`/api/mock-pzdb/${encodeURIComponent(VAULT + '__notes')}/_bulk_docs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          new_edits: false,
          docs: [
            {
              _id: 'note-3',
              _rev: '1-remotehash789',
              _revisions: { start: 1, ids: ['remotehash789'] },
              type: 'Note',
              content: 'written by another device',
            },
          ],
        }),
      });
      await pullDocuments(ADDRESS);
      const docsAfterPull = await readDocuments(ADDRESS);
      const note3 = docsAfterPull.find((d) => d.id === 'note-3');
      append(`6. pullDocuments -> note-3 present: ${Boolean(note3)}, content: ${note3?.content}`);
      if (!note3) throw new Error('FAIL: pullDocuments should have pulled note-3 from the mock server');

      // ── 7. syncNow: push+pull in one call — write note-4 locally, expect it pushed ──
      const w4 = await writeDocument(ADDRESS, 'note-4', { type: 'Note', content: 'via syncNow' });
      await syncNow(ADDRESS);
      const revsDiffCheck4 = await fetch(
        `/api/mock-pzdb/${encodeURIComponent(VAULT + '__notes')}/_revs_diff`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 'note-4': [w4.rev] }),
        }
      ).then((r) => r.json());
      append(`7. syncNow -> server has note-4: ${Object.keys(revsDiffCheck4).length === 0}`);
      if (Object.keys(revsDiffCheck4).length !== 0) {
        throw new Error('FAIL: syncNow should have pushed note-4 to the server');
      }

      // ── 8. Malformed pzdb:// address throws instead of silently misbehaving ──
      let threw = false;
      try {
        await readDocuments('https://not-a-pzdb-address.example/foo');
      } catch {
        threw = true;
      }
      append(`8. readDocuments(non-pzdb:// address) threw -> ${threw} (expect true)`);
      if (!threw) throw new Error('FAIL: a non-pzdb:// address should throw, not silently fail');

      append('ALL PASS');
      setStatus('pass');
    } catch (e) {
      append(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
      setStatus('fail');
    }
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>pzdb-resolver.ts — live I/O test (writeDocument / readDocuments / deleteDocument / sync)</h1>
      <button onClick={runTest} data-testid="run-test">Run test</button>
      <p data-testid="status">status: {status}</p>
      <pre data-testid="log">{log.join('\n')}</pre>
    </main>
  );
}
