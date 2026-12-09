'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  openCanvasCrdt,
  boardFingerprint,
  type CanvasCrdtSession,
  type CrdtCanvasItem,
} from '@/lib/pzdb/canvas-crdt';
import { listActivity } from '@/lib/pzdb/activity-log';
import { vaultNameFor } from '@/lib/pzdb/vault-naming';

/**
 * PROTOTYPE — proves Yjs and Activity Stream working as one system:
 *
 *   Yjs (canvas-crdt.ts)  --every mutation-->  Activity Stream (pzdb)
 *                                                     │
 *                                          read back with listActivity()
 *
 * Open this page in TWO tabs — they're independent Yjs peers over
 * BroadcastChannel, no server. Every place/move/remove writes a real
 * activity entry through the exact function core actions use
 * (logActivitySafely), into a REAL pzdb vault. The "Activity" panel
 * below reads that same vault directly — proving Yjs-originated actions
 * land in the same table everything else's activity does, with no
 * special-case code.
 *
 * NOTE: an earlier version of this page read activity back through a
 * local, zero-network GraphQL executor. That layer was removed — core
 * never needs GraphQL for anything, reads included, since a plain pzdb
 * read already works fully offline with no added indirection. GraphQL
 * stays reserved for circle/commons, where a real network request is
 * unavoidable because the data isn't local. See activity-log.ts.
 */

const COLORS = ['#e06377', '#52ab98', '#eeb011', '#6a4c93', '#118ab2', '#f4845f'];
const BOARD_ID = 'prototype-board';
const DEMO_DID = 'did:przma:demo';

export default function CanvasCrdtDemo() {
  const [items, setItems] = useState<CrdtCanvasItem[]>([]);
  const [connected, setConnected] = useState(true);
  const [peerId, setPeerId] = useState<number | null>(null);
  const [activity, setActivity] = useState<{ type: string; summary: string; createdAt: string }[]>([]);
  const sessionRef = useRef<CanvasCrdtSession | null>(null);
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const vault = vaultNameFor(DEMO_DID);

  const refreshActivity = useCallback(async () => {
    const entries = await listActivity(vault, 8);
    setActivity(entries.map((e) => ({ type: e.type, summary: e.summary, createdAt: e.createdAt })));
  }, [vault]);

  useEffect(() => {
    const session = openCanvasCrdt(BOARD_ID, DEMO_DID, vault);
    sessionRef.current = session;
    setPeerId(session.peerId);
    setItems(session.list());
    const stop = session.subscribe((next) => {
      setItems(next);
      // logActivitySafely (canvas-crdt.ts) is deliberately fire-and-forget —
      // same contract every other action's logging uses — so it hasn't
      // necessarily landed in pzdb yet at the instant this fires. A short
      // delay lets it land before we query; a real UI would instead
      // re-query on an interval or a dedicated "activity written" signal.
      setTimeout(() => void refreshActivity(), 200);
    });
    void refreshActivity();
    return () => {
      stop();
      session.destroy();
      sessionRef.current = null;
    };
  }, [refreshActivity, vault]);

  const addCard = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    const n = s.list().length;
    s.place({
      id: crypto.randomUUID(),
      did: `peer-${s.peerId}`,
      fileId: crypto.randomUUID(),
      label: `${String.fromCharCode(65 + (n % 26))}${s.peerId.toString().slice(-3)}`,
      x: 40 + (n % 5) * 130,
      y: 40 + Math.floor(n / 5) * 110,
      width: 110,
      height: 88,
    });
  }, []);

  const toggleConnection = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    const next = !s.isConnected();
    s.setConnected(next);
    setConnected(next);
    setItems(s.list());
  }, []);

  const onPointerDown = (e: React.PointerEvent, item: CrdtCanvasItem) => {
    const board = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      id: item.id,
      dx: e.clientX - board.left - item.x,
      dy: e.clientY - board.top - item.y,
    };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const s = sessionRef.current;
    if (!d || !s) return;
    const board = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
    s.move(d.id, Math.max(0, e.clientX - board.left - d.dx), Math.max(0, e.clientY - board.top - d.dy));
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  const fingerprint = boardFingerprint(items);

  return (
    <main style={S.page}>
      <h1 style={S.h1}>Yjs + Activity Stream — one system</h1>
      <p style={S.sub}>
        Two peers, no server, converging via a Yjs OR-Set. Every action also writes a real
        Activity Stream entry — a plain local pzdb read, no GraphQL involved, since core never
        needs it.
      </p>

      <div style={S.bar}>
        <button onClick={addCard} style={S.btn}>+ Add card</button>
        <button
          onClick={toggleConnection}
          style={{ ...S.btn, ...(connected ? S.btnOn : S.btnOff) }}
        >
          {connected ? '● connected — click to partition' : '○ partitioned — click to reconnect'}
        </button>
        <span style={S.meta}>peer {peerId ?? '…'}</span>
        <span style={S.meta}>{items.length} card{items.length === 1 ? '' : 's'}</span>
      </div>

      <div style={S.grid}>
        <div style={S.board}>
          {items.length === 0 && <p style={S.empty}>Empty board — add a card, or open a second tab.</p>}
          {items.map((item, i) => (
            <div
              key={item.id}
              onPointerDown={(e) => onPointerDown(e, item)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              style={{
                ...S.card,
                left: item.x,
                top: item.y,
                width: item.width,
                height: item.height,
                background: COLORS[i % COLORS.length],
              }}
            >
              <span style={S.cardLabel}>{item.label}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  sessionRef.current?.remove(item.id);
                }}
                style={S.cardX}
                aria-label="Remove card"
              >
                ×
              </button>
              <span style={S.cardPos}>
                {Math.round(item.x)},{Math.round(item.y)}
              </span>
            </div>
          ))}
        </div>

        <div style={S.activityPanel}>
          <p style={S.activityTitle}>Activity</p>
          {activity.length === 0 && <p style={S.activityEmpty}>no entries yet</p>}
          {activity.map((a, i) => (
            <div key={i} style={S.activityRow}>
              <span style={S.activityType}>{a.type}</span>
              <span style={S.activitySummary}>{a.summary}</span>
              <span style={S.activityTime}>{new Date(a.createdAt).toLocaleTimeString()}</span>
            </div>
          ))}
        </div>
      </div>

      <section style={S.fpWrap}>
        <p style={S.fpLabel}>BOARD FINGERPRINT — compare this line between tabs</p>
        <code style={S.fp} data-testid="fingerprint">{fingerprint}</code>
      </section>
    </main>
  );
}

const S: Record<string, React.CSSProperties> = {
  page: {
    maxWidth: 980,
    margin: '0 auto',
    padding: '32px 24px 64px',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    color: '#073b4c',
  },
  h1: { fontSize: 22, fontWeight: 700, margin: '0 0 6px', letterSpacing: '-0.01em' },
  sub: { fontSize: 14, color: '#8a6838', margin: '0 0 22px', lineHeight: 1.5 },
  code: {
    fontFamily: 'ui-monospace, Menlo, monospace',
    fontSize: 12,
    background: '#f7ece5',
    padding: '1px 5px',
    borderRadius: 4,
  },
  bar: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 },
  btn: {
    border: '1px solid #ecd7cb',
    background: '#fff',
    color: '#073b4c',
    padding: '8px 14px',
    borderRadius: 9,
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  btnOn: { borderColor: '#62b635', color: '#437c24', background: 'rgba(98,182,53,0.10)' },
  btnOff: { borderColor: '#b3261e', color: '#b3261e', background: 'rgba(179,38,30,0.08)' },
  meta: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12, color: '#8a6838' },
  grid: { display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 16 },
  board: {
    position: 'relative',
    height: 380,
    border: '1px solid #ecd7cb',
    borderRadius: 12,
    background:
      'radial-gradient(#ecd7cb 1.3px, transparent 1.3px) -6px -6px / 24px 24px, #fbf1ec',
    overflow: 'hidden',
    touchAction: 'none',
  },
  empty: { position: 'absolute', top: 20, left: 20, fontSize: 13, color: '#8a6838', margin: 0 },
  card: {
    position: 'absolute',
    borderRadius: 10,
    cursor: 'grab',
    userSelect: 'none',
    touchAction: 'none',
    color: '#fff',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 2px 10px -4px rgba(16,40,34,.4)',
  },
  cardLabel: { fontSize: 18, fontWeight: 700, letterSpacing: '0.02em' },
  cardX: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 20,
    height: 20,
    borderRadius: '50%',
    border: 'none',
    background: 'rgba(0,0,0,.35)',
    color: '#fff',
    fontSize: 13,
    lineHeight: 1,
    cursor: 'pointer',
  },
  cardPos: {
    position: 'absolute',
    bottom: 4,
    left: 7,
    fontFamily: 'ui-monospace, Menlo, monospace',
    fontSize: 9.5,
    opacity: 0.8,
  },
  activityPanel: {
    border: '1px solid #ecd7cb',
    borderRadius: 12,
    background: '#fff',
    padding: 14,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    height: 380,
    overflowY: 'auto',
  },
  activityTitle: {
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: '#8a6838',
    margin: '0 0 4px',
  },
  activityEmpty: { fontSize: 12.5, color: '#8a6838', margin: 0 },
  activityRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    padding: '8px 0',
    borderBottom: '1px solid #f7ece5',
  },
  activityType: {
    fontFamily: 'ui-monospace, Menlo, monospace',
    fontSize: 10.5,
    fontWeight: 700,
    color: '#437c24',
  },
  activitySummary: { fontSize: 12.5 },
  activityTime: { fontSize: 10.5, color: '#8a6838' },
  fpWrap: {
    marginTop: 16,
    padding: '14px 16px',
    border: '1px solid #ecd7cb',
    borderRadius: 10,
    background: '#fff',
  },
  fpLabel: {
    fontSize: 10,
    fontWeight: 700,
    letterSpacing: '0.1em',
    color: '#8a6838',
    margin: '0 0 8px',
  },
  fp: {
    fontFamily: 'ui-monospace, Menlo, monospace',
    fontSize: 12.5,
    wordBreak: 'break-all',
    color: '#073b4c',
  },
};
