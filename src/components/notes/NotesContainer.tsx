'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { readDocuments, writeDocument, deleteDocument } from '@/lib/pzdb/pzdb-resolver';
import { logActivitySafely } from '@/lib/pzdb/activity-log';
import { vaultNameFor } from '@/lib/pzdb/vault-naming';
import { PzdbCollabEditor } from '@/components/PzdbCollabEditor';

/**
 * A real Notes screen — genuinely new, not a port. The desktop app's own
 * App.tsx shows Notes as a Placeholder ("coming soon", confirmed by reading
 * it directly), so there's no Tauri behavior to mirror here. Built using
 * pzdb-resolver.ts directly (no files/CAS involved — notes are pure text) and
 * the already-tested PzdbCollabEditor for the note body.
 *
 * TWO SEPARATE PZDB TABLES, ONE SHARED id — same "reference, don't embed"
 * convention used elsewhere in pzdb (e.g. ActivityStreams actor/object refs):
 *   - "notes" holds small metadata docs: { title, updatedAt }
 *   - "notes_body" holds the Yjs-encoded body content, via PzdbCollabEditor
 * Kept separate rather than one combined document specifically so
 * PzdbCollabEditor (already built, already tested) can be reused completely
 * unchanged — it owns writing yjsState/plainText to its own document, and
 * knows nothing about a note's title.
 */
interface NoteMeta {
  id: string;
  rev: string;
  title: string;
  updatedAt: string;
}

export default function NotesContainer({ did }: { did: string }) {
  const VAULT = vaultNameFor(did);
  const NOTES_ADDRESS = `pzdb://${VAULT}/notes`;
  const NOTES_BODY_ADDRESS = `pzdb://${VAULT}/notes_body`;
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [status, setStatus] = useState('loading');

  const refresh = useCallback(async () => {
    const docs = await readDocuments(NOTES_ADDRESS);
    const list = docs
      .filter((d) => d.type === 'Note')
      .map((d) => ({
        id: d.id,
        rev: d.rev,
        title: (d.title as string) ?? 'Untitled note',
        updatedAt: (d.updatedAt as string) ?? '',
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    setNotes(list);
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [NOTES_ADDRESS]);

  useEffect(() => {
    refresh().then(() => setStatus('ready'));
  }, [refresh]);

  // REAL BUG FOUND VIA TESTING, FIXED HERE: this must depend on [selectedId]
  // ONLY, not [selectedId, notes]. `notes` refreshes for reasons that have
  // nothing to do with the currently-open note (e.g. a DIFFERENT note's
  // rename confirming in the background) — if this effect also re-ran on
  // every such refresh, it would blindly reset titleDraft to whatever's
  // currently persisted, silently discarding whatever the user is mid-typing
  // in the title field. A ref holds the latest notes list so this can still
  // read current data without re-running on every unrelated notes change.
  const notesRef = useRef(notes);
  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);

  useEffect(() => {
    const current = notesRef.current.find((n) => n.id === selectedId);
    setTitleDraft(current?.title ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Debounced auto-save on title change, NOT onBlur. onBlur turned out to be
  // genuinely unreliable here — testing showed the browser doesn't always
  // fire it when focus moves from this input straight into the ProseMirror
  // editor below (confirmed via instrumented tracing: the blur handler
  // simply never ran on the second note in a row, in the exact same
  // fill-title-then-click-editor sequence that worked fine for the first).
  // A debounced watcher on the value itself has no dependency on any
  // particular DOM event firing, so it can't have that failure mode.
  useEffect(() => {
    if (!selectedId) return;
    const current = notesRef.current.find((n) => n.id === selectedId);
    if (!current || !titleDraft.trim() || titleDraft === current.title) return;
    const timer = setTimeout(() => {
      renameNote(selectedId, titleDraft.trim());
    }, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titleDraft, selectedId]);

  const createNote = async () => {
    const id = crypto.randomUUID();
    await writeDocument(NOTES_ADDRESS, id, {
      type: 'Note',
      title: 'Untitled note',
      updatedAt: new Date().toISOString(),
    });
    await refresh();
    setSelectedId(id);
    logActivitySafely(VAULT, { type: 'Create', summary: 'Created a note', objectType: 'Note', objectId: id, actor: did });
  };

  const renameNote = async (id: string, title: string) => {
    // notesRef, not `notes` — this can be invoked from inside a debounce
    // timer whose enclosing closure may be older than the latest `notes`
    // state (see the debounce effect's own comment). The ref is always
    // current regardless of which render's closure is calling this.
    const current = notesRef.current.find((n) => n.id === id);
    if (!current) return;
    await writeDocument(
      NOTES_ADDRESS,
      id,
      { type: 'Note', title, updatedAt: new Date().toISOString() },
      current.rev
    );
    await refresh();
  };

  const deleteNote = async (id: string) => {
    const current = notesRef.current.find((n) => n.id === id);
    if (!current) return;
    await deleteDocument(NOTES_ADDRESS, id, current.rev);
    // The note body document (notes_body table) is deliberately left as an
    // orphan rather than deleted here — same tradeoff as leaving a tombstone
    // revision behind elsewhere in pzdb; a real "vacuum unreferenced bodies"
    // pass would be new, separate work, not silently bolted on to delete.
    if (selectedId === id) setSelectedId(null);
    await refresh();
    logActivitySafely(VAULT, { type: 'Delete', summary: `Deleted "${current.title}"`, objectType: 'Note', objectId: id, actor: did });
  };

  return (
    <div className="oli-content-inner" data-testid="notes-status" data-status={status}>
      <div className="oli-screen-head">
        <h1>Notes</h1>
        <p>Write things down and find them again.</p>
      </div>

      <div className="notes-split" style={{ display: 'flex', gap: 16, padding: '12px 9px 0', height: 'calc(100% - 60px)' }}>
        <div className="notes-list" style={{ width: 240, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button className="ghost-btn" onClick={createNote} data-testid="new-note-button">
            + New note
          </button>

          {notes.length === 0 ? (
            <div className="empty" style={{ padding: '24px 8px' }}>
              <p>No notes yet</p>
              <button type="button" className="ghost-btn" onClick={createNote}>Write your first note</button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, overflowY: 'auto' }}>
              {notes.map((n) => (
                <div
                  key={n.id}
                  data-testid={`note-row-${n.id}`}
                  onClick={() => setSelectedId(n.id)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    cursor: 'pointer',
                    background: selectedId === n.id ? 'rgba(212,175,55,0.15)' : 'transparent',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {n.title || 'Untitled note'}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteNote(n.id);
                    }}
                    aria-label={`Delete ${n.title}`}
                    data-testid={`delete-note-${n.id}`}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', opacity: 0.6 }}
                  >
                    🗑️
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className={`notes-pane${selectedId ? '' : ' is-empty'}`} style={{ flex: 1, minWidth: 0 }}>
          {selectedId ? (
            <div key={selectedId} style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%' }}>
              <input
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                data-testid="note-title-input"
                data-note-id={selectedId}
                placeholder="Note title"
                style={{
                  fontSize: 20,
                  fontWeight: 600,
                  border: 'none',
                  borderBottom: '1px solid var(--border, #ddd)',
                  padding: '4px 2px',
                  background: 'transparent',
                }}
              />
              <PzdbCollabEditor pzdbAddress={NOTES_BODY_ADDRESS} docId={selectedId} />
            </div>
          ) : (
            <div className="empty" style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <p>Pick a note on the left to read or edit it, or start a new one.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
