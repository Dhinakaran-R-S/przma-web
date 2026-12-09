'use client';

import { useEffect, useState } from 'react';
import * as schema from '@/lib/pzdb/schema';
import * as opfsStore from '@/lib/pzdb/opfs-arrow-store';
import * as syncState from '@/lib/pzdb/sync-state';
import * as namespaceRegistry from '@/lib/pzdb/namespace-registry';
import * as syncClient from '@/lib/pzdb/pzdb-sync-client';
import * as resolver from '@/lib/pzdb/pzdb-resolver';
import * as cas from '@/lib/pzdb/cas';
import * as filesVault from '@/lib/pzdb/files-vault';
import * as blobSync from '@/lib/pzdb/blob-sync';
import * as hashBlobMod from '@/lib/pzdb/hash-blob';
import { blake3 } from '@noble/hashes/blake3.js';

/**
 * Manual testing console. Exposes every pzdb function on `window.pzdb`, grouped by
 * source file, so each one can be called individually from the browser DevTools
 * console with real args and inspected one line at a time — no orchestrated test
 * script deciding the sequence for you.
 *
 * This page does not assert anything itself. It's a workbench, not a test.
 */
export default function ManualTestConsole() {
  const [ready, setReady] = useState(false);
  const [files, setFiles] = useState<string[]>([]);

  useEffect(() => {
    (window as unknown as { pzdb: unknown }).pzdb = {
      schema,
      opfs: opfsStore,
      syncState,
      namespaceRegistry,
      syncClient,
      resolver,
      cas,
      filesVault,
      blobSync,
      hashBlob: hashBlobMod,
      blake3,
      // Convenience: a fixed table name so console commands are copy-pasteable.
      table: 'manual_test',
      baseUrl: '/api/mock-pzdb/manual_test',
      // Convenience: a fixed pzdb:// address for the resolver group (File 6).
      address: 'pzdb://manual_vault/manual_table',
    };
    setReady(true);
  }, []);

  const listOpfsFiles = async () => {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    // @ts-expect-error -- entries() is real in browsers, not yet in all lib.dom.d.ts versions
    for await (const [name] of root.entries()) {
      names.push(name);
    }
    setFiles(names.sort());
  };

  const clearOpfs = async () => {
    const root = await navigator.storage.getDirectory();
    // @ts-expect-error -- entries() is real in browsers, not yet in all lib.dom.d.ts versions
    for await (const [name] of root.entries()) {
      await root.removeEntry(name);
    }
    await listOpfsFiles();
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace', maxWidth: 900 }}>
      <h1>pzdb manual test console</h1>
      <p>
        {ready ? 'window.pzdb is ready — open DevTools console (F12) and start calling functions.' : 'loading...'}
      </p>

      <div style={{ margin: '16px 0', display: 'flex', gap: 8 }}>
        <button onClick={listOpfsFiles} data-testid="list-files">List OPFS files</button>
        <button onClick={clearOpfs} data-testid="clear-opfs">Clear ALL OPFS files (reset)</button>
      </div>

      <pre data-testid="file-list" style={{ background: '#111', color: '#0f0', padding: 12 }}>
        OPFS files:{'\n'}{files.length ? files.join('\n') : '(none — click "List OPFS files")'}
      </pre>

      <hr />
      <p>
        window.pzdb.table = "manual_test"<br />
        window.pzdb.baseUrl = "/api/mock-pzdb/manual_test"<br />
        window.pzdb.address = "pzdb://manual_vault/manual_table"
      </p>
    </main>
  );
}
