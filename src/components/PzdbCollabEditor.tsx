'use client';

import { useEffect, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import * as Y from 'yjs';
import { readDocuments, writeDocument } from '@/lib/pzdb/pzdb-resolver';
import { encodeYDocState, applyEncodedYDocState } from '@/lib/pzdb/yjs-codec';

/**
 * A real Tiptap + Yjs editor whose content is persisted through pzdb.
 *
 * SCOPE: this is Tier 1 from the Huly-codebase research — adopting the same
 * third-party libraries Huly uses (yjs, Tiptap's Collaboration extension), NOT
 * Huly's own code (which is Svelte-based and EPL-licensed, and wasn't usable here
 * regardless — see that conversation). This is fresh code.
 *
 * WHAT'S REAL: the Y.Doc's content is genuinely CRDT-structured (via Tiptap's
 * Collaboration extension, which binds ProseMirror's document model to a Yjs
 * XmlFragment), and its encoded state round-trips through pzdb's writeDocument/
 * readDocuments exactly like any other document.
 *
 * WHAT'S NOT HERE: no live multi-user sync. There's no `provider` configured on
 * the Collaboration extension, so this Y.Doc never talks to a network — it's used
 * purely as a well-structured local storage format. Wiring in a live provider
 * (e.g. Hocuspocus) is a separate, later step that needs an actual running
 * collaboration server.
 */
export function PzdbCollabEditor({ pzdbAddress, docId }: { pzdbAddress: string; docId: string }) {
  const yDocRef = useRef<Y.Doc | null>(null);
  const [currentRev, setCurrentRev] = useState<string | null>(null);
  const [status, setStatus] = useState('loading');
  const [loadedInitialContent, setLoadedInitialContent] = useState(false);

  if (!yDocRef.current) {
    yDocRef.current = new Y.Doc();
  }

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ undoRedo: false }), // Collaboration provides its own undo/redo
      Collaboration.configure({ document: yDocRef.current }),
    ],
    immediatelyRender: false,
  });

  // Load existing content from pzdb (if any) before letting the user type.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const docs = await readDocuments(pzdbAddress);
      const existing = docs.find((d) => d.id === docId);
      if (existing && typeof existing.yjsState === 'string' && !cancelled) {
        await applyEncodedYDocState(yDocRef.current!, existing.yjsState);
        setCurrentRev(existing.rev as string);
      }
      if (!cancelled) {
        setLoadedInitialContent(true);
        setStatus('ready');
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pzdbAddress, docId]);

  const save = async () => {
    if (!editor) return;
    setStatus('saving');
    const yjsState = await encodeYDocState(yDocRef.current!);
    const { rev } = await writeDocument(
      pzdbAddress,
      docId,
      { type: 'Note', yjsState, plainText: editor.getText(), updatedAt: new Date().toISOString() },
      currentRev
    );
    setCurrentRev(rev);
    setStatus('saved');
  };

  return (
    <div>
      <p data-testid="editor-status">status: {status}</p>
      <button onClick={save} data-testid="save-button" disabled={!loadedInitialContent}>
        Save to pzdb
      </button>
      <div data-testid="editor-content" style={{ border: '1px solid #888', padding: 8, minHeight: 120 }}>
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
