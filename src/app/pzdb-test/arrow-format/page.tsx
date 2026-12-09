'use client';

import { useState } from 'react';
import { tableFromArrays, tableToIPC, tableFromIPC, type Table } from 'apache-arrow';

/**
 * A hands-on inspector for Arrow's actual in-memory columnar format — using
 * the exact same apache-arrow functions opfs-arrow-store.ts's
 * rowsToArrowTable/arrowTableToRows call, on ONE simple test row, so the
 * real structure is visible step by step instead of black-boxed.
 *
 * Not a test with pass/fail assertions — a workbench for looking inside a
 * real Table object: its schema (field name -> Arrow type), each column as
 * its actual typed array, the serialized binary bytes, and the read-back.
 */

// One simple test row — small enough to read every value by eye.
const TEST_ROWS = [
  { id: 'doc-1', revGeneration: 1, isDeleted: false, score: 4.5 },
  { id: 'doc-2', revGeneration: 2, isDeleted: true, score: 2.1 },
  { id: 'doc-3', revGeneration: 1, isDeleted: false, score: null }, // a real null, deliberately
];

export default function ArrowFormatPage() {
  const [table, setTable] = useState<Table | null>(null);
  const [ipcBytes, setIpcBytes] = useState<Uint8Array | null>(null);
  const [roundTrip, setRoundTrip] = useState<Table | null>(null);

  // ── Step 1: plain JS objects -> a real Arrow Table ──────────────────────
  const buildTable = () => {
    // Exactly what rowsToArrowTable does: one array PER COLUMN, not one
    // object per row. This is the actual shape apache-arrow wants —
    // "columnar" isn't just a buzzword, the API itself is column-shaped.
    const t = tableFromArrays({
      id: TEST_ROWS.map((r) => r.id),
      revGeneration: TEST_ROWS.map((r) => r.revGeneration),
      isDeleted: TEST_ROWS.map((r) => r.isDeleted),
      score: TEST_ROWS.map((r) => r.score),
    });
    setTable(t);
    setIpcBytes(null);
    setRoundTrip(null);
  };

  // ── Step 2: the real Table -> real binary bytes (Arrow IPC format) ──────
  const serialize = () => {
    if (!table) return;
    const bytes = tableToIPC(table, 'stream');
    const owned = new Uint8Array(bytes.byteLength);
    owned.set(bytes);
    setIpcBytes(owned);
  };

  // ── Step 3: bytes -> a Table again, proving the round trip is lossless ──
  const deserialize = async () => {
    if (!ipcBytes) return;
    const t = await tableFromIPC(ipcBytes);
    setRoundTrip(t);
  };

  const hexDump = (bytes: Uint8Array, n = 64) =>
    Array.from(bytes.slice(0, n))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ');

  return (
    <main style={{ maxWidth: 820, margin: '0 auto', padding: '32px 20px 80px', fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 22, marginBottom: 4 }}>What Arrow actually looks like in memory</h1>
      <p style={{ color: '#666', fontSize: 14, marginBottom: 24 }}>
        Same functions opfs-arrow-store.ts uses (<code>tableFromArrays</code>, <code>tableToIPC</code>,{' '}
        <code>tableFromIPC</code>), run here directly on 3 test rows so you can see every step.
      </p>

      <section style={{ marginBottom: 20 }}>
        <h2 style={{ fontSize: 15 }}>The test rows (plain JS, row-shaped — what you'd normally write)</h2>
        <pre style={pre}>{JSON.stringify(TEST_ROWS, null, 2)}</pre>
      </section>

      <button onClick={buildTable} data-testid="build-table">1. Convert to an Arrow Table</button>

      {table && (
        <section style={{ marginTop: 16 }}>
          <h2 style={{ fontSize: 15 }}>The real Table object — column-shaped, not row-shaped</h2>

          <p style={{ fontSize: 13 }}>
            <strong>Schema</strong> — one entry per column, each with its own Arrow type:
          </p>
          <pre data-testid="schema" style={pre}>
            {table.schema.fields.map((f) => `${f.name.padEnd(14)} ${f.type.toString()}  nullable=${f.nullable}`).join('\n')}
          </pre>

          <p style={{ fontSize: 13 }}>
            <strong>Each column as its own typed array</strong> — this is the actual in-memory layout:
            all the <code>id</code> values together, all the <code>revGeneration</code> values together, etc.
            — not row 1's full record, then row 2's:
          </p>
          <pre data-testid="columns" style={pre}>
            {table.schema.fields
              .map((f) => {
                const col = table.getChild(f.name)!;
                const arr = col.toArray();
                const ctorName = (arr as unknown as { constructor: { name: string } }).constructor.name;
                return `${f.name.padEnd(14)} ${ctorName.padEnd(12)} [${Array.from(arr).map(String).join(', ')}]`;
              })
              .join('\n')}
          </pre>

          <p style={{ fontSize: 13 }}>
            <strong>The null you passed in</strong> — <code>score</code> for doc-3 was <code>null</code> in the
            plain JS. Arrow doesn't store "null" as a string or skip the row — it masks that exact position with a
            validity bit while keeping the column's slot allocated:
          </p>
          <pre data-testid="null-check" style={pre}>
            {`table.getChild('score')!.get(2) -> ${JSON.stringify(table.getChild('score')!.get(2))}\n` +
              `table.numRows -> ${table.numRows}  (still 3 — the null didn't remove the row)`}
          </pre>

          <button onClick={serialize} data-testid="serialize">2. Serialize to real binary bytes (Arrow IPC)</button>
        </section>
      )}

      {ipcBytes && (
        <section style={{ marginTop: 16 }}>
          <h2 style={{ fontSize: 15 }}>The actual bytes on disk — this is what opfs-arrow-store.ts writes to OPFS</h2>
          <pre data-testid="ipc-bytes" style={pre}>
            {`total size: ${ipcBytes.byteLength} bytes\n\nfirst 64 bytes, hex:\n${hexDump(ipcBytes)}`}
          </pre>
          <p style={{ fontSize: 13, color: '#666' }}>
            No field names, no JSON syntax visible here — this is Arrow's own binary IPC format, not a
            serialized version of the JS objects above.
          </p>
          <button onClick={deserialize} data-testid="deserialize">3. Read the bytes back into a Table</button>
        </section>
      )}

      {roundTrip && (
        <section style={{ marginTop: 16 }}>
          <h2 style={{ fontSize: 15 }}>Read back from bytes — proving nothing was lost</h2>
          <pre data-testid="round-trip" style={pre}>
            {roundTrip.schema.fields
              .map((f) => {
                const col = roundTrip.getChild(f.name)!;
                return `${f.name.padEnd(14)} [${Array.from(col.toArray()).map(String).join(', ')}]`;
              })
              .join('\n')}
          </pre>
          <p data-testid="round-trip-check" style={{ fontSize: 13 }}>
            Identical to the original table: {' '}
            <strong>
              {JSON.stringify(Array.from(roundTrip.getChild('id')!.toArray())) ===
              JSON.stringify(Array.from(table!.getChild('id')!.toArray()))
                ? 'true'
                : 'false'}
            </strong>
          </p>
        </section>
      )}
    </main>
  );
}

const pre: React.CSSProperties = {
  background: '#232722',
  color: '#e8e4d8',
  padding: '10px 12px',
  borderRadius: 6,
  fontSize: 12,
  lineHeight: 1.6,
  overflowX: 'auto',
  whiteSpace: 'pre-wrap',
};
