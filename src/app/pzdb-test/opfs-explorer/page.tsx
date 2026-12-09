'use client';

import { useState } from 'react';
import { readAllRows } from '@/lib/pzdb/opfs-arrow-store';
import { getLastPulledSeq, getPendingWrites } from '@/lib/pzdb/sync-state';

/**
 * A real OPFS browser built into the app itself, for environments where Chrome
 * DevTools' Application > Storage > Origin Private File System panel isn't
 * available (it's a relatively recent addition and isn't in every Chrome
 * channel/version). Everything here is real navigator.storage.getDirectory() I/O —
 * no simulation.
 *
 * File naming convention mirrors opfs-arrow-store.ts's opfsFileName() and
 * sync-state.ts's opfsSyncStateFileName() (both internal/unexported there) so this
 * page can figure out which table a given OPFS file belongs to, purely for display.
 */

type FileEntry = {
  name: string;
  size: number;
  lastModified: number;
  kind: 'arrow-table' | 'sync-state' | 'unknown';
  tableName: string | null;
};

export default function OpfsExplorerPage() {
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<'decoded' | 'raw'>('decoded');
  const [content, setContent] = useState<string>('');
  const [status, setStatus] = useState('idle');

  function classify(name: string): Pick<FileEntry, 'kind' | 'tableName'> {
    if (name.startsWith('pzdb__') && name.endsWith('__sync-state.json')) {
      return { kind: 'sync-state', tableName: name.slice('pzdb__'.length, -'__sync-state.json'.length) };
    }
    if (name.startsWith('pzdb__') && name.endsWith('.arrow')) {
      return { kind: 'arrow-table', tableName: name.slice('pzdb__'.length, -'.arrow'.length) };
    }
    return { kind: 'unknown', tableName: null };
  }

  const refresh = async () => {
    setStatus('listing...');
    const root = await navigator.storage.getDirectory();
    const list: FileEntry[] = [];
    // @ts-expect-error -- entries() is real in browsers, not yet in all lib.dom.d.ts versions
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'file') continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      list.push({ name, size: file.size, lastModified: file.lastModified, ...classify(name) });
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    setEntries(list);
    setStatus(`${list.length} file(s)`);
  };

  const view_ = async (entry: FileEntry, mode: 'decoded' | 'raw') => {
    setSelected(entry.name);
    setView(mode);

    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(entry.name);
    const file = await handle.getFile();

    if (mode === 'raw') {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hexLines: string[] = [];
      for (let i = 0; i < Math.min(bytes.length, 512); i += 16) {
        const chunk = bytes.slice(i, i + 16);
        const hex = Array.from(chunk).map((b) => b.toString(16).padStart(2, '0')).join(' ');
        const ascii = Array.from(chunk).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
        hexLines.push(`${i.toString(16).padStart(8, '0')}  ${hex.padEnd(47)}  ${ascii}`);
      }
      setContent(
        `${entry.name} — ${bytes.length} bytes total (showing first ${Math.min(bytes.length, 512)})\n\n` +
          hexLines.join('\n')
      );
      return;
    }

    // Decoded view: reuse the ALREADY-TESTED read functions rather than
    // re-implementing Arrow/JSON parsing here — this proves the real functions
    // agree with what's on disk, instead of a second parallel implementation that
    // could silently drift from them.
    if (entry.kind === 'arrow-table' && entry.tableName) {
      const rows = await readAllRows(entry.tableName);
      setContent(`readAllRows("${entry.tableName}") -> ${rows.length} row(s)\n\n${JSON.stringify(rows, null, 2)}`);
    } else if (entry.kind === 'sync-state' && entry.tableName) {
      const seq = await getLastPulledSeq(entry.tableName);
      const pending = await getPendingWrites(entry.tableName);
      setContent(
        `getLastPulledSeq("${entry.tableName}") -> ${seq}\n\n` +
          `getPendingWrites("${entry.tableName}") -> ${JSON.stringify(pending, null, 2)}`
      );
    } else {
      const text = await file.text();
      setContent(text);
    }
  };

  const download = async (entry: FileEntry) => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(entry.name);
    const file = await handle.getFile();
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = entry.name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const remove = async (entry: FileEntry) => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(entry.name);
    if (selected === entry.name) {
      setSelected(null);
      setContent('');
    }
    await refresh();
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace', display: 'flex', gap: 24 }}>
      <div style={{ minWidth: 420 }}>
        <h1>OPFS explorer</h1>
        <p data-testid="status">status: {status}</p>
        <button onClick={refresh} data-testid="refresh">Refresh file list</button>

        <table style={{ marginTop: 12, width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid #888' }}>
              <th>name</th>
              <th>kind</th>
              <th>bytes</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.name} data-testid="file-row" style={{ borderBottom: '1px solid #333' }}>
                <td>{e.name}</td>
                <td>{e.kind}</td>
                <td>{e.size}</td>
                <td style={{ display: 'flex', gap: 4 }}>
                  <button onClick={() => view_(e, 'decoded')} data-testid={`view-decoded-${e.name}`}>decoded</button>
                  <button onClick={() => view_(e, 'raw')} data-testid={`view-raw-${e.name}`}>raw</button>
                  <button onClick={() => download(e)} data-testid={`download-${e.name}`}>download</button>
                  <button onClick={() => remove(e)} data-testid={`delete-${e.name}`}>delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div style={{ flex: 1 }}>
        <h2>{selected ? `${selected} (${view})` : 'select a file'}</h2>
        <pre data-testid="content" style={{ background: '#111', color: '#0f0', padding: 12, whiteSpace: 'pre-wrap', maxHeight: '80vh', overflow: 'auto' }}>
          {content}
        </pre>
      </div>
    </main>
  );
}
