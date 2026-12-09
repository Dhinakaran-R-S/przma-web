/**
 * yjs-codec.ts
 * ─────────────
 * Small, framework-agnostic helpers for persisting a Yjs document's state through
 * pzdb. This is NOT copied from Huly — it's fresh code, using the same underlying
 * third-party `yjs` package Huly also depends on (see the Huly codebase research:
 * yjs/y-prosemirror/@hocuspocus are plain open-source npm packages, not Huly's own
 * code, so adopting them directly here carries no license entanglement with Huly's
 * EPL-2.0-licensed platform code).
 *
 * WHY BASE64, NOT RAW BYTES:
 *   PzdbRow.body (schema.ts) is a JSON string, not a binary field. Y.encodeStateAsUpdate
 *   returns a Uint8Array — base64-encoding it lets it travel inside that JSON string
 *   without inventing a new binary column on PzdbRow. This does inflate size by ~33%
 *   versus raw bytes, which matters if documents get large — a real tradeoff, not
 *   hidden here, worth revisiting (e.g. a dedicated binary column) if editor documents
 *   turn out to be big enough for that overhead to matter in practice.
 *
 * NO LIVE SYNC HERE:
 *   This only covers persisting/restoring a Yjs doc's state to/from pzdb for a SINGLE
 *   editing session (offline-first, like everything else in pzdb). It does NOT wire up
 *   a live WebSocket provider (e.g. Hocuspocus) for real-time multi-user collaboration
 *   — that needs an actual running collaboration server, which doesn't exist yet. This
 *   is deliberately scoped to "Yjs as a CRDT-friendly storage format," not "live
 *   collaboration," per the explicit decision to build client-only work first.
 */

import * as Y from "yjs";

// Same compiled Rust/WASM module hash-worker.ts uses for BLAKE3 — this file
// also uses its base64Encode/base64Decode exports, in place of the manual
// String.fromCharCode/charCodeAt per-byte loops a plain btoa/atob round trip
// needs (btoa/atob only accept/return "binary strings", not Uint8Array
// directly). Loaded via a <script> tag (not `import`) because wasm-pack's
// `no-modules` target — the one that also works inside hash-worker.ts's
// classic Worker via importScripts() — is a plain global-attaching script,
// usable the same way from a page's main thread.
declare function wasm_bindgen(wasmUrl: string): Promise<unknown>;
declare namespace wasm_bindgen {
  function base64Encode(data: Uint8Array): string;
  function base64Decode(data: string): Uint8Array;
}

let wasmReady: Promise<boolean> | null = null;

/** Loads the WASM module once, resolving to false (never rejecting) on any
 *  failure — including simply not being in a browser at all (SSR/Node has
 *  no `document` to inject a &lt;script&gt; into) — so callers always have a
 *  working pure-JS fallback rather than a hard dependency on WASM loading. */
function ensureWasmLoaded(): Promise<boolean> {
  if (wasmReady) return wasmReady;

  wasmReady = (async () => {
    if (typeof document === "undefined") return false;
    try {
      if (typeof wasm_bindgen === "undefined") await new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/wasm/pzdb/pzdb_wasm.js";
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("failed to load pzdb wasm glue script"));
        document.head.appendChild(script);
      });
      await wasm_bindgen("/wasm/pzdb/pzdb_wasm_bg.wasm");
      return true;
    } catch {
      return false;
    }
  })();

  return wasmReady;
}

function jsEncodeBase64(update: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < update.length; i++) {
    binary += String.fromCharCode(update[i]);
  }
  return btoa(binary);
}

function jsDecodeBase64(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Encodes a Yjs document's full state as a base64 string, suitable for storing in
 *  a PzdbRow's `body` JSON. */
export async function encodeYDocState(yDoc: Y.Doc): Promise<string> {
  const update = Y.encodeStateAsUpdate(yDoc);
  if (await ensureWasmLoaded()) return wasm_bindgen.base64Encode(update);
  return jsEncodeBase64(update);
}

/** Applies a base64-encoded Yjs update (from encodeYDocState) onto a document. Safe
 *  to call on a fresh, empty Y.Doc to fully restore prior state. */
export async function applyEncodedYDocState(yDoc: Y.Doc, encoded: string): Promise<void> {
  const bytes = (await ensureWasmLoaded()) ? wasm_bindgen.base64Decode(encoded) : jsDecodeBase64(encoded);
  Y.applyUpdate(yDoc, bytes);
}
