// Shared CRDT layer for the multi-mode canvas — one Y.Doc per canvas
// session, with calendar events, vault entries, and chat messages as
// shared types on it, so concurrent edits across modes/devices/
// platforms converge without conflict. GraphQL remains the system of
// record; this is the live, optimistic sync layer on top.
//
// Cross-platform note: Yjs itself is plain JS and portable, but
// `y-websocket`'s WebsocketProvider was written for browsers and may
// rely on browser globals beyond `WebSocket` (e.g. reconnect-on-focus
// behavior tied to `document`/`window`). I have not verified whether
// the version you'd pin works unmodified in React Native, or needs a
// different provider (some teams use a plain WebSocket + a thinner
// sync protocol in RN instead of y-websocket directly) — treat that as
// an open question for when the RN canvas app is actually built,
// rather than an assumption baked into this file.
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';

export function createCanvasDoc(sessionId: string, wsUrl: string) {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(wsUrl, `canvas-session-${sessionId}`, doc);

  return {
    doc,
    provider,
    calendarEvents: doc.getMap('calendarEvents'),
    vaultItems: doc.getMap('vaultItems'),
    chatMessages: doc.getArray('chatMessages'),
  };
}
