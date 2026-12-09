/**
 * hash-worker.ts
 * ────────────────
 * Web Worker that hashes a Blob with BLAKE3 off the main thread.
 *
 * WHY THIS EXISTS: @noble/hashes is pure JavaScript and measured at roughly
 * 7.7 MB/s in a real browser. Hashing on the main thread freezes the UI for
 * the whole duration — ~2 s for an 11 MB file, ~15 s for 100 MB, minutes for
 * a gigabyte. That's not a tuning problem, it's the wrong thread.
 *
 * A Worker doesn't make hashing faster. It makes it not block anything.
 * WASM is the piece that makes the hashing itself faster, not just
 * off-thread — see getWasmHasher() below.
 *
 * WHY THE BLOB IS PASSED IN WHOLE: Blob is structured-cloneable and is a
 * *handle*, not the bytes — postMessage'ing it doesn't copy the file's
 * contents. The worker then slices it itself, so the bytes are read inside the
 * worker and never cross a thread boundary in bulk.
 */

import { blake3 } from "@noble/hashes/blake3.js";

export interface HashWorkerRequest {
  id: number;
  blob: Blob;
  chunkSize: number;
}

export type HashWorkerResponse =
  | { id: number; type: "progress"; bytesHashed: number; totalBytes: number }
  | { id: number; type: "done"; hash: string }
  | { id: number; type: "error"; message: string };

/** Minimal shape of the wasm-bindgen `Blake3Hasher` class this worker needs —
 *  avoids depending on the generated .d.ts (which isn't a module here, since
 *  it's loaded via importScripts, not import). */
interface WasmBlake3Hasher {
  update(data: Uint8Array): void;
  finalizeHex(): string;
  free(): void;
}

// Declared by the generated no-modules glue script once importScripts() runs
// it — classic Workers can't use ES `import`, so wasm-pack's `no-modules`
// target (a plain global-attaching script, loadable via importScripts) is
// the one that fits this file, not the more common `web`/`bundler` targets.
// `"dom"` (this project's tsconfig lib) doesn't include WebWorker globals —
// declared locally rather than adding the "webworker" lib project-wide,
// since this is the only file that needs it.
declare function importScripts(...urls: string[]): void;
declare function wasm_bindgen(wasmUrl: string): Promise<unknown>;
declare namespace wasm_bindgen {
  function Blake3Hasher(): WasmBlake3Hasher; // constructed via `new`, declared for typing only
}

let wasmReady: Promise<boolean> | null = null;

/** Loads and initializes the compiled Rust BLAKE3 WASM module exactly once.
 *  Resolves to false (never rejects) on any failure — an older browser
 *  without WASM support, a blocked/missing static asset, whatever — so the
 *  caller can fall back to the pure-JS implementation instead of breaking
 *  the whole upload. Same "degrade, don't break" approach hash-blob.ts
 *  already uses for Worker availability itself. */
function ensureWasmLoaded(): Promise<boolean> {
  if (wasmReady) return wasmReady;

  wasmReady = (async () => {
    try {
      // Absolute path — resolves against the origin root regardless of
      // where the bundler emits this worker's own script, unlike a
      // relative importScripts() path.
      importScripts("/wasm/pzdb/pzdb_wasm.js");
      await wasm_bindgen("/wasm/pzdb/pzdb_wasm_bg.wasm");
      return true;
    } catch {
      return false;
    }
  })();

  return wasmReady;
}

self.onmessage = async (event: MessageEvent<HashWorkerRequest>) => {
  const { id, blob, chunkSize } = event.data;

  try {
    const useWasm = await ensureWasmLoaded();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hasher: WasmBlake3Hasher | ReturnType<typeof blake3.create> = useWasm
      ? new (wasm_bindgen as unknown as { Blake3Hasher: new () => WasmBlake3Hasher }).Blake3Hasher()
      : blake3.create();

    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, blob.size);
      const slice = blob.slice(offset, end);
      hasher.update(new Uint8Array(await slice.arrayBuffer()));

      const progress: HashWorkerResponse = {
        id,
        type: "progress",
        bytesHashed: end,
        totalBytes: blob.size,
      };
      self.postMessage(progress);
    }

    const hash = useWasm
      ? (hasher as WasmBlake3Hasher).finalizeHex()
      : Array.from((hasher as ReturnType<typeof blake3.create>).digest())
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");

    if (useWasm) (hasher as WasmBlake3Hasher).free();

    const done: HashWorkerResponse = { id, type: "done", hash };
    self.postMessage(done);
  } catch (err) {
    const error: HashWorkerResponse = {
      id,
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(error);
  }
};
