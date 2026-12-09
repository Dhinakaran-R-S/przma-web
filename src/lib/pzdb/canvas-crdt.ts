/**
 * canvas-crdt.ts
 * ────────────────
 * The live-collaboration engine — Yjs applied to the CANVAS ITEM
 * COLLECTION, not text. Rebuilt after an earlier version of this file was
 * removed from disk; this pass also wires it into Activity Stream, which
 * is the actual integration the other two pieces were missing.
 *
 * ── WHY THIS SHAPE (unchanged reasoning from the first build) ───────────
 *
 * `Y.Map<Y.Map>` — an outer map keyed by item id (the OR-Set: concurrent
 * placements/removals never collide because ids are unique per item), each
 * value its own inner map of fields (each field its own LWW register, so a
 * concurrent move and resize on the SAME item both survive instead of one
 * clobbering the other via whole-value replace).
 *
 * ── WHAT'S NEW THIS PASS: real integration, not three separate demos ────
 *
 * Every mutation here — place/move/remove — also writes a REAL
 * ActivityStreams entry through the exact same `logActivitySafely`
 * (activity-log.ts) that pzdb-backed core actions use. That single call is
 * the entire integration: it means
 *   - the Yjs-converged board and the Activity Stream are never out of
 *     sync with each other on purpose — every state change has a
 *     corresponding ledger entry, written at the same moment;
 *   - anything reading `listActivity()` (activity-log.ts) sees these
 *     entries with ZERO new code — they already read the `activity`
 *     pzdb table, and this just writes into it from a second source;
 *   - the distinction discussed earlier holds exactly: Yjs is "current
 *     converged state," Activity Stream is "the ledger of how it got
 *     there" — this file is where that split is actually implemented,
 *     not just described.
 *
 * The activity vault is a REAL pzdb vault (not a demo stand-in) so a
 * plain local read against that same vault genuinely sees these entries
 * — see canvas-crdt-demo/page.tsx. No GraphQL involved anywhere in this
 * path: core never needs it, reads included, so this never reaches for
 * it even for convenience.
 */

import * as Y from "yjs";
import { logActivitySafely } from "./activity-log";

export interface CrdtCanvasItem {
  id: string;
  did: string;
  fileId: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  createdAt: string;
  updatedAt: string;
}

type Msg =
  | { t: "update"; u: Uint8Array }
  | { t: "state"; u: Uint8Array }
  | { t: "state-request" };

/** Marks updates that arrived from a peer, so we never echo them back out. */
const REMOTE = Symbol("remote");

export interface CanvasCrdtSession {
  readonly peerId: number;
  readonly did: string;
  list(): CrdtCanvasItem[];
  place(item: Omit<CrdtCanvasItem, "createdAt" | "updatedAt">): void;
  move(id: string, x: number, y: number): void;
  resize(id: string, width: number, height: number): void;
  remove(id: string): void;
  subscribe(fn: (items: CrdtCanvasItem[]) => void): () => void;
  setConnected(connected: boolean): void;
  isConnected(): boolean;
  destroy(): void;
}

/**
 * `activityVault` is a REAL pzdb vault address — pass the same vault a
 * GraphQL query will read from (see the demo page) so the integration is
 * genuine, not two disconnected stores that happen to look similar.
 */
export function openCanvasCrdt(boardId: string, did: string, activityVault: string): CanvasCrdtSession {
  const doc = new Y.Doc();
  const items = doc.getMap<Y.Map<unknown>>("items");
  const channel = new BroadcastChannel(`przma-canvas-${boardId}`);
  let connected = true;

  const post = (msg: Msg) => channel.postMessage(msg);

  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE || !connected) return;
    post({ t: "update", u: update });
  });

  channel.onmessage = (event: MessageEvent<Msg>) => {
    if (!connected) return;
    const msg = event.data;
    if (msg.t === "state-request") {
      post({ t: "state", u: Y.encodeStateAsUpdate(doc) });
      return;
    }
    Y.applyUpdate(doc, msg.u, REMOTE);
  };

  post({ t: "state-request" });

  const readItem = (id: string, map: Y.Map<unknown>): CrdtCanvasItem => ({
    id,
    did: map.get("did") as string,
    fileId: map.get("fileId") as string,
    label: map.get("label") as string,
    x: map.get("x") as number,
    y: map.get("y") as number,
    width: map.get("width") as number,
    height: map.get("height") as number,
    createdAt: map.get("createdAt") as string,
    updatedAt: map.get("updatedAt") as string,
  });

  const list = (): CrdtCanvasItem[] => {
    const out: CrdtCanvasItem[] = [];
    items.forEach((map, id) => out.push(readItem(id, map)));
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  };

  return {
    peerId: doc.clientID,
    did,

    list,

    place(item) {
      const now = new Date().toISOString();
      doc.transact(() => {
        const map = new Y.Map<unknown>();
        map.set("did", item.did);
        map.set("fileId", item.fileId);
        map.set("label", item.label);
        map.set("x", item.x);
        map.set("y", item.y);
        map.set("width", item.width);
        map.set("height", item.height);
        map.set("createdAt", now);
        map.set("updatedAt", now);
        items.set(item.id, map);
      });
      // THE INTEGRATION — same activity-log.ts every pzdb action uses.
      logActivitySafely(activityVault, {
        type: "Create",
        summary: `Placed "${item.label}" on the live board (peer ${doc.clientID})`,
        objectType: "CanvasItem",
        objectId: item.id,
        actor: item.did,
      });
    },

    move(id, x, y) {
      const map = items.get(id);
      if (!map) return; // removed concurrently — nothing to move, that's fine
      doc.transact(() => {
        map.set("x", x);
        map.set("y", y);
        map.set("updatedAt", new Date().toISOString());
      });
      logActivitySafely(activityVault, {
        type: "Update",
        summary: `Moved "${map.get("label")}" on the live board`,
        objectType: "CanvasItem",
        objectId: id,
        actor: did,
      });
    },

    resize(id, width, height) {
      const map = items.get(id);
      if (!map) return;
      doc.transact(() => {
        map.set("width", width);
        map.set("height", height);
        map.set("updatedAt", new Date().toISOString());
      });
      logActivitySafely(activityVault, {
        type: "Update",
        summary: `Resized "${map.get("label")}" on the live board`,
        objectType: "CanvasItem",
        objectId: id,
        actor: did,
      });
    },

    remove(id) {
      const map = items.get(id);
      const label = map?.get("label");
      items.delete(id);
      logActivitySafely(activityVault, {
        type: "Delete",
        summary: `Removed "${label ?? id}" from the live board`,
        objectType: "CanvasItem",
        objectId: id,
        actor: did,
      });
    },

    subscribe(fn) {
      const handler = () => fn(list());
      items.observeDeep(handler);
      return () => items.unobserveDeep(handler);
    },

    setConnected(next) {
      const wasConnected = connected;
      connected = next;
      if (!wasConnected && next) {
        post({ t: "state", u: Y.encodeStateAsUpdate(doc) });
        post({ t: "state-request" });
      }
    },

    isConnected: () => connected,

    destroy() {
      channel.close();
      doc.destroy();
    },
  };
}

export function boardFingerprint(list: CrdtCanvasItem[]): string {
  return list.map((i) => `${i.label}@${Math.round(i.x)},${Math.round(i.y)}`).join(" | ") || "(empty)";
}
