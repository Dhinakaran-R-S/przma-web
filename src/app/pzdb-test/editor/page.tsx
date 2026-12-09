'use client';

import { PzdbCollabEditor } from '@/components/PzdbCollabEditor';

// Fixed (not random) so reloading this page points at the SAME document —
// persistence across reload is exactly what this page exists to demonstrate.
const ADDRESS = 'pzdb://editor_test_vault/notes';

export default function EditorTestPage() {
  return (
    <main style={{ padding: 24, fontFamily: 'monospace', maxWidth: 700 }}>
      <h1>Tiptap + Yjs editor, persisted via pzdb</h1>
      <p>address: {ADDRESS}</p>
      <PzdbCollabEditor pzdbAddress={ADDRESS} docId="doc-1" />
    </main>
  );
}
