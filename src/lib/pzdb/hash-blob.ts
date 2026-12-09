/**
 * hash-blob.ts
 * ──────────────
 * Front door for BLAKE3-hashing a Blob, with the Worker(s) handled for you.
 *
 * Uses a small POOL of Web Workers when available (browser, main thread) and
 * falls back to inline hashing when Workers aren't available at all (SSR, a
 * Node test runner, or a context where Worker construction fails). The
 * fallback is deliberate rather than a hard failure: the hash is identical
 * either way — the only difference is which thread(s) pay for it — so a
 * missing Worker should degrade responsiveness, not break the feature.
 *
 * WHY A POOL, NOT ONE REUSED WORKER (changed from the original single-Worker
 * design): a single Worker is still exactly one JS thread. Routing concurrent
 * hash requests to it by `id` keeps their RESPONSES from getting confused
 * with each other, but it does NOT make the hashing itself run in parallel —
 * BLAKE3's `hasher.update()` call per chunk is synchronous, CPU-bound work;
 * only the `await slice.arrayBuffer()` between chunks yields, so two
 * concurrent requests on one worker interleave chunk-by-chunk at best, never
 * truly overlap, and total CPU time is unchanged. Verified live: recording
 * Chrome's Performance panel during a 4-file concurrent upload showed
 * exactly one `Worker: ...hash-worker_ts.js` lane with four back-to-back
 * blocks, not four overlapping ones — this pool is the direct fix for that,
 * giving VaultContainer's now-parallel `mapWithConcurrency` upload path
 * (see VaultContainer.tsx) real multi-core hashing to match.
 *
 * Pool size is capped at POOL_SIZE — matching DEFAULT_PARALLELISM elsewhere
 * in pzdb (blob-sync.ts, files-vault.ts) since there's no benefit hashing
 * more files at once than the upload pipeline will actually run concurrently,
 * and also capped by hardwareConcurrency so this doesn't oversubscribe a
 * low-core-count device.
 */

import { blake3 } from "@noble/hashes/blake3.js";
import type { HashWorkerRequest, HashWorkerResponse } from "./hash-worker";

export const DEFAULT_HASH_CHUNK_SIZE = 4 * 1024 * 1024;
const POOL_SIZE =
  typeof navigator !== "undefined" && navigator.hardwareConcurrency
    ? Math.max(1, Math.min(4, navigator.hardwareConcurrency))
    : 4;

export interface HashBlobOptions {
  chunkSize?: number;
  onProgress?: (bytesHashed: number, totalBytes: number) => void;
  /** Force the inline path — used by tests that want to compare the two. */
  forceInline?: boolean;
}

const pool: Worker[] = [];
let workerUnavailable = false;
let nextRequestId = 1;
let nextWorkerIndex = 0;

/** Round-robin pick — each call gets the next worker in rotation, so
 *  POOL_SIZE concurrent calls spread across POOL_SIZE real threads instead
 *  of all landing on worker 0. Good enough for this pool's actual size (a
 *  handful of workers, matching upload concurrency) — not worth tracking
 *  per-worker busy state for that scale. */
function getWorker(): Worker | null {
  if (workerUnavailable) return null;
  if (typeof Worker === "undefined") {
    workerUnavailable = true;
    return null;
  }

  if (pool.length < POOL_SIZE) {
    try {
      // This exact `new URL(..., import.meta.url)` form is what lets the
      // bundler discover and emit the worker as its own chunk — a plain
      // string path would not be bundled and would 404 at runtime.
      const w = new Worker(new URL("./hash-worker.ts", import.meta.url));
      pool.push(w);
    } catch {
      // Worker construction can fail in restricted contexts. If the pool
      // has at least one worker already, keep using those; only fall back
      // to inline hashing entirely if NONE could be created.
      if (pool.length === 0) {
        workerUnavailable = true;
        return null;
      }
    }
  }

  const w = pool[nextWorkerIndex % pool.length];
  nextWorkerIndex += 1;
  return w;
}

function toHex(digest: Uint8Array): string {
  return Array.from(digest)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Inline (main-thread) incremental hash — the fallback, and what the Worker
 *  itself does internally. Kept here so both paths are visibly the same
 *  algorithm rather than two implementations that could drift. */
async function hashInline(
  blob: Blob,
  chunkSize: number,
  onProgress?: (bytesHashed: number, totalBytes: number) => void
): Promise<string> {
  const hasher = blake3.create();
  for (let offset = 0; offset < blob.size; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, blob.size);
    hasher.update(new Uint8Array(await blob.slice(offset, end).arrayBuffer()));
    onProgress?.(end, blob.size);
  }
  return toHex(hasher.digest());
}

/**
 * Hashes a Blob with BLAKE3, off the main thread when possible.
 *
 * The result is byte-identical to hashing the whole buffer at once — verified
 * in a real browser, and the property BLAKE3's incremental API guarantees.
 */
export async function hashBlob(blob: Blob, opts: HashBlobOptions = {}): Promise<string> {
  const chunkSize = opts.chunkSize ?? DEFAULT_HASH_CHUNK_SIZE;

  const w = opts.forceInline ? null : getWorker();
  if (!w) {
    return hashInline(blob, chunkSize, opts.onProgress);
  }

  const id = nextRequestId++;

  return new Promise<string>((resolve, reject) => {
    const onMessage = (event: MessageEvent<HashWorkerResponse>) => {
      const msg = event.data;
      if (msg.id !== id) return; // another in-flight request's message

      if (msg.type === "progress") {
        opts.onProgress?.(msg.bytesHashed, msg.totalBytes);
        return;
      }

      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);

      if (msg.type === "done") resolve(msg.hash);
      else reject(new Error(`hashBlob: worker failed — ${msg.message}`));
    };

    const onError = (event: ErrorEvent) => {
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
      reject(new Error(`hashBlob: worker error — ${event.message}`));
    };

    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);

    const request: HashWorkerRequest = { id, blob, chunkSize };
    w.postMessage(request);
  });
}

/** True when hashing will actually run off the main thread. Lets callers and
 *  diagnostics report reality instead of assuming. */
export function isWorkerHashingAvailable(): boolean {
  return getWorker() !== null;
}
