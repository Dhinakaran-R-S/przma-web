'use client';

import { useCallback, useRef, useState } from 'react';
import * as resolver from '@/lib/pzdb/pzdb-resolver';
import * as cas from '@/lib/pzdb/cas';
import * as blobSync from '@/lib/pzdb/blob-sync';
import { describeBackendConfig } from '@/lib/pzdb/endpoints';
import { generateNextRev, parseRev } from '@/lib/pzdb/schema';

/**
 * System check — a single page that exercises every pzdb subsystem live,
 * against the in-memory mock servers, so the whole stack can be verified by
 * clicking rather than by reading test output in a terminal.
 *
 * Deliberately NOT a unit-test page: each section runs the REAL functions the
 * app itself uses (pzdb-resolver, cas, blob-sync, files-vault) against real
 * OPFS and real HTTP, and shows what actually came back. A green result here
 * means the real code path works, not that a mock agreed with itself.
 *
 * Mock endpoints in play:
 *   /api/mock-pzdb/... — CouchDB-protocol sync (_revs_diff/_bulk_docs/_changes)
 *   /api/mock-blob/... — chunked resumable blob upload (verifies BLAKE3)
 */

type Status = 'idle' | 'running' | 'pass' | 'fail';

const VAULT = 'system_check_vault';
const DID = 'did:web:system-check.local';

function useSection() {
  const [status, setStatus] = useState<Status>('idle');
  const [lines, setLines] = useState<string[]>([]);
  const log = useCallback((s: string) => setLines((prev) => [...prev, s]), []);
  const reset = useCallback(() => {
    setLines([]);
    setStatus('running');
  }, []);
  return { status, setStatus, lines, log, reset };
}

function Section({
  n,
  title,
  subtitle,
  status,
  lines,
  onRun,
  runLabel = 'Run',
  children,
}: {
  n: number;
  title: string;
  subtitle: string;
  status: Status;
  lines: string[];
  onRun?: () => void;
  runLabel?: string;
  children?: React.ReactNode;
}) {
  const color =
    status === 'pass' ? '#2f7a4f' : status === 'fail' ? '#b3261e' : status === 'running' ? '#8a6d1f' : '#666';
  return (
    <section
      style={{
        border: '1px solid #d8d3c6',
        borderRadius: 10,
        padding: '14px 16px',
        marginBottom: 14,
        background: '#fbfaf7',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <strong style={{ fontFamily: 'monospace', color: '#888' }}>{String(n).padStart(2, '0')}</strong>
        <strong style={{ fontSize: 15 }}>{title}</strong>
        <span style={{ color: '#777', fontSize: 13 }}>{subtitle}</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          <span
            data-testid={`status-${n}`}
            style={{ fontFamily: 'monospace', fontSize: 12, color, fontWeight: 600 }}
          >
            {status.toUpperCase()}
          </span>
          {onRun && (
            <button onClick={onRun} data-testid={`run-${n}`} disabled={status === 'running'}>
              {runLabel}
            </button>
          )}
        </span>
      </div>
      {children}
      {lines.length > 0 && (
        <pre
          data-testid={`log-${n}`}
          style={{
            marginTop: 10,
            marginBottom: 0,
            background: '#232722',
            color: '#e8e4d8',
            padding: '10px 12px',
            borderRadius: 6,
            fontSize: 12,
            lineHeight: 1.55,
            overflowX: 'auto',
            whiteSpace: 'pre-wrap',
          }}
        >
          {lines.join('\n')}
        </pre>
      )}
    </section>
  );
}

export default function SystemCheckPage() {
  const s1 = useSection(); // pzdb core
  const s2 = useSection(); // activity streams
  const s3 = useSection(); // sync
  const s4 = useSection(); // CAS + dedup
  const s5 = useSection(); // blob chunking
  const [opfsFiles, setOpfsFiles] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadPct, setUploadPct] = useState(0);

  // ── 1. pzdb core: write → read → revise → delete ────────────────────────
  const runCore = async () => {
    s1.reset();
    try {
      const addr = `pzdb://${VAULT}/core_check`;
      const id = `doc_${Date.now()}`;

      const w1 = await resolver.writeDocument(addr, id, { type: 'Note', content: 'first version' });
      s1.log(`writeDocument → rev ${w1.rev}  (generation ${parseRev(w1.rev).generation})`);

      let docs = await resolver.readDocuments(addr);
      const found = docs.find((d) => d.id === id);
      s1.log(`readDocuments → found "${found?.content}"`);
      if (found?.content !== 'first version') throw new Error('content mismatch after write');

      const w2 = await resolver.writeDocument(addr, id, { type: 'Note', content: 'second version' }, w1.rev);
      s1.log(`revise → rev ${w2.rev}  (generation ${parseRev(w2.rev).generation}, parent ${w1.rev.slice(0, 8)}…)`);
      if (parseRev(w2.rev).generation !== 2) throw new Error('generation did not increment');

      docs = await resolver.readDocuments(addr);
      const revised = docs.find((d) => d.id === id);
      s1.log(`readDocuments → now "${revised?.content}" (latest revision wins)`);
      if (revised?.content !== 'second version') throw new Error('revision not reflected');

      await resolver.deleteDocument(addr, id, w2.rev);
      docs = await resolver.readDocuments(addr);
      const gone = !docs.find((d) => d.id === id);
      s1.log(`deleteDocument → excluded from reads: ${gone}`);
      if (!gone) throw new Error('deleted doc still returned');

      s1.log('generateNextRev(null) → ' + generateNextRev(null));
      s1.log('✓ storage, revisions, and soft-delete all behaving');
      s1.setStatus('pass');
    } catch (e) {
      s1.log(`✗ ${e instanceof Error ? e.message : String(e)}`);
      s1.setStatus('fail');
    }
  };

  // ── 2. ActivityStreams / JSON-LD round-trip ─────────────────────────────
  const runActivity = async () => {
    s2.reset();
    try {
      const addr = `pzdb://${VAULT}/activities`;

      // Plain-URL @context — the common case, stored as-is.
      const noteId = `note_${Date.now()}`;
      await resolver.writeDocument(addr, noteId, {
        type: 'Note',
        '@context': 'https://www.w3.org/ns/activitystreams',
        content: 'hello from an AS2 note',
      });

      // Inline object @context — hashed + deduplicated via namespace registry.
      const followId = `follow_${Date.now()}`;
      await resolver.writeDocument(addr, followId, {
        type: 'Follow',
        '@context': { '@vocab': 'https://example.org/custom#' },
        actor: { id: 'user-1', type: 'Person' },
        object: { id: 'user-2', type: 'Person' },
      });

      const docs = await resolver.readDocuments(addr);
      const note = docs.find((d) => d.id === noteId);
      const follow = docs.find((d) => d.id === followId);

      s2.log(`Note   type=${JSON.stringify(note?.type)}  @context=${JSON.stringify(note?.['@context'])}`);
      if (note?.['@context'] !== 'https://www.w3.org/ns/activitystreams') {
        throw new Error('plain-URL @context did not round-trip');
      }
      s2.log('  → plain URL passed through unchanged (no hashing needed)');

      s2.log(`Follow type=${JSON.stringify(follow?.type)}  @context=${JSON.stringify(follow?.['@context'])}`);
      if (typeof follow?.['@context'] !== 'object') {
        throw new Error('inline @context did not resolve back to an object');
      }
      s2.log('  → inline object was hashed to a blake3: ref, then resolved back on read');
      s2.log(`  → nested refs kept as stubs: actor=${JSON.stringify(follow?.actor)}`);

      s2.log('✓ AS2 type + @context extraction and reconstruction working');
      s2.setStatus('pass');
    } catch (e) {
      s2.log(`✗ ${e instanceof Error ? e.message : String(e)}`);
      s2.setStatus('fail');
    }
  };

  // ── 3. Sync push/pull against the mock CouchDB-protocol server ──────────
  const runSync = async () => {
    s3.reset();
    try {
      const table = `sync_check_${Math.random().toString(36).slice(2, 7)}`;
      const addr = `pzdb://${VAULT}/${table}`;
      const baseUrl = `/api/mock-pzdb/${VAULT}__${table}`;

      const w = await resolver.writeDocument(addr, 'local-doc', { type: 'Note', content: 'written locally' });
      s3.log(`wrote local doc → rev ${w.rev}`);

      await resolver.pushDocuments(addr);
      s3.log('pushDocuments → POST _revs_diff, POST _bulk_docs');

      const diff = await fetch(`${baseUrl}/_revs_diff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 'local-doc': [w.rev] }),
      }).then((r) => r.json());
      s3.log(`server _revs_diff for our rev → ${JSON.stringify(diff)}  (empty = server has it)`);
      if (Object.keys(diff).length !== 0) throw new Error('server did not receive the pushed doc');

      // Simulate another device writing straight to the server.
      await fetch(`${baseUrl}/_bulk_docs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          new_edits: false,
          docs: [
            {
              _id: 'remote-doc',
              _rev: '1-remotehash',
              _revisions: { start: 1, ids: ['remotehash'] },
              type: 'Note',
              content: 'written by another device',
            },
          ],
        }),
      });
      s3.log('another device pushed "remote-doc" directly to the server');

      await resolver.pullDocuments(addr);
      const docs = await resolver.readDocuments(addr);
      const remote = docs.find((d) => d.id === 'remote-doc');
      s3.log(`pullDocuments → GET _changes, GET doc → local now has: "${remote?.content}"`);
      if (!remote) throw new Error('pull did not bring in the remote doc');

      s3.log('✓ full push/pull cycle over real HTTP against the mock');
      s3.setStatus('pass');
    } catch (e) {
      s3.log(`✗ ${e instanceof Error ? e.message : String(e)}`);
      s3.setStatus('fail');
    }
  };

  // ── 4. CAS: BLAKE3 addressing, dedup, ref-counting ──────────────────────
  const runCas = async () => {
    s4.reset();
    try {
      const bytes = new Uint8Array(64 * 1024);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 13) & 0xff;

      const a = await cas.put(bytes, 'application/octet-stream', 'system-check');
      s4.log(`put()      → ${a.casUri.slice(0, 26)}…  isNew=${a.isNew}`);

      const b = await cas.put(bytes, 'application/octet-stream', 'system-check');
      s4.log(`put() same → isNew=${b.isNew}  (false = deduplicated, no second copy written)`);
      if (b.isNew) throw new Error('identical content was not deduplicated');

      const entry = await cas.stat(a.casUri);
      s4.log(`stat()     → size=${entry?.sizeBytes}B refCount=${entry?.refCount}  (2 = both put()s counted)`);
      if (entry?.refCount !== 2) throw new Error(`expected refCount 2, got ${entry?.refCount}`);

      const read = await cas.get(a.casUri);
      const identical = read.length === bytes.length && read.every((v, i) => v === bytes[i]);
      s4.log(`get()      → ${read.length}B, byte-identical to original: ${identical}`);
      if (!identical) throw new Error('bytes changed in storage');

      await cas.deref(a.casUri);
      const afterOne = await cas.stat(a.casUri);
      s4.log(`deref()    → refCount now ${afterOne?.refCount}  (blob still present)`);

      await cas.deref(a.casUri);
      const afterTwo = await cas.stat(a.casUri);
      s4.log(`deref()    → entry is now ${afterTwo === null ? 'gone' : 'STILL PRESENT'}  (deleted at refCount 0)`);
      if (afterTwo !== null) throw new Error('blob not removed when refCount hit 0');

      s4.log('✓ content addressing, dedup, and ref-counted deletion all correct');
      s4.setStatus('pass');
    } catch (e) {
      s4.log(`✗ ${e instanceof Error ? e.message : String(e)}`);
      s4.setStatus('fail');
    }
  };

  // ── 5. Blob chunking + streaming + resumable upload (REAL file) ─────────
  const runBlobUpload = async (file: File) => {
    s5.reset();
    setUploadPct(0);
    try {
      s5.log(`file: "${file.name}"  ${(file.size / 1024 / 1024).toFixed(2)} MB  type=${file.type || '(none)'}`);
      const expectedChunks = Math.max(1, Math.ceil(file.size / cas.CHUNK_SIZE));
      s5.log(`chunk size ${cas.CHUNK_SIZE / 1024 / 1024} MB → ${expectedChunks} chunk(s)`);

      // Streaming store into OPFS CAS — incremental hash, never fully buffered.
      const t0 = performance.now();
      const { casUri, isNew } = await cas.putFromBlob(file, file.type || null, 'system-check', (done, total) => {
        setUploadPct(Math.round((done / total) * 50)); // first half of the bar = hashing
      });
      const hashMs = Math.round(performance.now() - t0);
      const hash = casUri.replace(/^cas:/, '');
      s5.log(`putFromBlob → ${hash.slice(0, 24)}…  isNew=${isNew}  (${hashMs} ms, streamed + incrementally hashed)`);

      // getBlob returns a File handle — no bytes read into memory.
      const handle = await cas.getBlob(hash);
      s5.log(`getBlob     → ${(handle.size / 1024 / 1024).toFixed(2)} MB File handle (no buffering)`);

      // Clean server state so this run is a genuine from-scratch upload.
      await fetch(`/api/mock-blob/${hash}/reset`, { method: 'DELETE' });

      // Interrupted upload — only if the file is big enough to have >1 chunk.
      if (expectedChunks > 1) {
        const failAt = Math.min(1, expectedChunks - 1);
        try {
          await blobSync.uploadBlobChunked(hash, {
            beforeChunk: (i) => {
              if (i === failAt) throw new Error(`simulated connection drop before chunk ${failAt}`);
            },
          });
          s5.log('⚠ expected a simulated failure but upload completed');
        } catch {
          const mid = await blobSync.getUploadStatus(hash);
          s5.log(`interrupted at chunk ${failAt} → server holds chunks ${JSON.stringify(mid.received)}`);
        }
      } else {
        s5.log('single-chunk file — skipping the interrupt/resume step');
      }

      // Resume (or first full run) with live progress.
      const t1 = performance.now();
      const result = await blobSync.uploadBlobChunked(hash, {
        onProgress: (p) => setUploadPct(50 + Math.round((p.bytesSent / p.totalBytes) * 50)),
      });
      const upMs = Math.round(performance.now() - t1);
      s5.log(`upload      → sent=${result.chunksSent} skipped=${result.chunksSkipped} (${upMs} ms)`);
      if (expectedChunks > 1 && result.chunksSkipped === 0) {
        throw new Error('resume sent everything again instead of skipping delivered chunks');
      }

      s5.log(`server verified reassembled BLAKE3: ${result.hash === hash}`);
      if (result.hash !== hash) throw new Error('server-side hash did not match — chunking corrupted the file');
      s5.log(`server-reported size: ${result.sizeBytes} B (local ${file.size} B) → ${result.sizeBytes === file.size}`);
      if (result.sizeBytes !== file.size) throw new Error('size mismatch after reassembly');

      const again = await blobSync.uploadBlobChunked(hash);
      s5.log(`re-upload   → sent=${again.chunksSent} (0 = idempotent, nothing re-sent)`);

      setUploadPct(100);
      s5.log('✓ streamed into OPFS, chunked, interrupted, resumed, and server-verified');
      s5.setStatus('pass');
      await refreshOpfs();
    } catch (e) {
      s5.log(`✗ ${e instanceof Error ? e.message : String(e)}`);
      s5.setStatus('fail');
    }
  };

  const refreshOpfs = async () => {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    // @ts-expect-error entries() is real in browsers, not in every lib.dom.d.ts
    for await (const [name] of root.entries()) names.push(name);
    setOpfsFiles(names.sort());
  };

  const runAll = async () => {
    await runCore();
    await runActivity();
    await runSync();
    await runCas();
    await refreshOpfs();
  };

  return (
    <main
      style={{
        maxWidth: 900,
        margin: '0 auto',
        padding: '32px 20px 80px',
        fontFamily: 'system-ui, sans-serif',
        color: '#1c1e22',
      }}
    >
      <h1 style={{ margin: '0 0 4px', fontSize: 24 }}>PRZMA system check</h1>
      <p style={{ margin: '0 0 12px', color: '#666', fontSize: 14 }}>
        Runs the real pzdb code paths against real OPFS and whichever backend is configured below.
      </p>

      <div
        data-testid="backend-mode"
        style={{
          display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center',
          padding: '8px 12px', marginBottom: 20, borderRadius: 8,
          background: '#f1efe9', border: '1px solid #d8d3c6',
          fontFamily: 'monospace', fontSize: 12,
        }}
      >
        <span style={{ color: '#666' }}>backend:</span>
        {(() => {
          const cfg = describeBackendConfig();
          const pill = (label: string, mode: string) => (
            <span key={label}>
              {label}={' '}
              <strong style={{ color: mode === 'real' ? '#b3261e' : '#2f7a4f' }}>{mode}</strong>
            </span>
          );
          return (
            <>
              {pill('global', cfg.global)}
              {pill('pzdbSync', cfg.pzdbSync)}
              {pill('blob', cfg.blob)}
              <span style={{ color: '#888', marginLeft: 'auto' }}>
                switch with NEXT_PUBLIC_PZDB_BACKEND=real
              </span>
            </>
          );
        })()}
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 20 }}>
        <button onClick={runAll} data-testid="run-all">Run checks 1–4</button>
        <button onClick={refreshOpfs} data-testid="refresh-opfs">Refresh OPFS list</button>
      </div>

      <Section n={1} title="pzdb core storage" subtitle="write · read · revise · soft-delete"
        status={s1.status} lines={s1.lines} onRun={runCore} />

      <Section n={2} title="ActivityStreams / JSON-LD" subtitle="type + @context extraction and reconstruction"
        status={s2.status} lines={s2.lines} onRun={runActivity} />

      <Section n={3} title="Sync" subtitle="push/pull over HTTP against the mock CouchDB protocol"
        status={s3.status} lines={s3.lines} onRun={runSync} />

      <Section n={4} title="CAS" subtitle="BLAKE3 addressing · dedup · ref-counted deletion"
        status={s4.status} lines={s4.lines} onRun={runCas} />

      <Section
        n={5}
        title="Blob chunking + streaming"
        subtitle="pick a real file — larger than 4 MB exercises resume"
        status={s5.status}
        lines={s5.lines}
        onRun={() => fileInputRef.current?.click()}
        runLabel="Choose file…"
      >
        <input
          ref={fileInputRef}
          type="file"
          style={{ display: 'none' }}
          data-testid="blob-file-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) runBlobUpload(f);
          }}
        />
        {uploadPct > 0 && (
          <div style={{ marginTop: 10, height: 6, background: '#e5e0d4', borderRadius: 3, overflow: 'hidden' }}>
            <div
              data-testid="upload-progress"
              style={{ width: `${uploadPct}%`, height: '100%', background: '#2f7a4f', transition: 'width .15s' }}
            />
          </div>
        )}
      </Section>

      <h2 style={{ fontSize: 15, margin: '24px 0 8px' }}>Live OPFS contents</h2>
      <pre
        data-testid="opfs-list"
        style={{
          background: '#232722', color: '#e8e4d8', padding: '10px 12px',
          borderRadius: 6, fontSize: 12, lineHeight: 1.6, overflowX: 'auto',
        }}
      >
        {opfsFiles.length ? opfsFiles.join('\n') : '(click "Refresh OPFS list")'}
      </pre>
    </main>
  );
}
