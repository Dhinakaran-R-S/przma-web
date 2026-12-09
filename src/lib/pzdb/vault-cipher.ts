/**
 * vault-cipher.ts
 * ───────────────
 * At-rest encryption for vault blobs: the browser side of the Rust cipher in
 * wasm-pzdb/src/vault_cipher.rs, which is byte-compatible with
 * przma-platform/src/crypto.rs (verified both directions in that crate's tests).
 *
 *   PRZMAE01 | 19-byte random prefix | 64 KiB XChaCha20-Poly1305 STREAM chunks
 *
 * WHAT THIS FILE IS, AND IS NOT
 *  - It is the engine: key generation, encrypting/decrypting bytes and Blobs.
 *  - It is NOT wired into the upload/vault flow yet, deliberately. Turning
 *    encryption on changes what the server can do with a file (it cannot index
 *    or preview ciphertext), how files are shared with circles (they need the
 *    key), and what happens when a key is lost (the files are gone). Those are
 *    product decisions; see docs in the PR / hand-over notes.
 *  - It does NOT store keys. Where the 32-byte key lives (a passphrase-wrapped
 *    copy in IndexedDB, a hardware key, …) is the caller's job.
 *
 * The content id of an encrypted blob stays the BLAKE3 hash of the PLAINTEXT, so
 * deduplication and `serverCas` mapping keep working on content, not ciphertext.
 */

export const VAULT_KEY_BYTES = 32;
const MAGIC = [0x50, 0x52, 0x5a, 0x4d, 0x41, 0x45, 0x30, 0x31]; // "PRZMAE01"
const PREFIX_BYTES = 19;
const HEADER_BYTES = 8 + PREFIX_BYTES;
const TAG_BYTES = 16;

/** The slice of the wasm-bindgen module this file uses. */
export interface VaultWasm {
  vaultChunkSize(): number;
  encryptBlob(key: Uint8Array, prefix: Uint8Array, data: Uint8Array): Uint8Array;
  decryptBlob(key: Uint8Array, data: Uint8Array): Uint8Array;
  VaultEncryptor: new (key: Uint8Array, prefix: Uint8Array) => {
    header(): Uint8Array;
    encryptNext(chunk: Uint8Array): Uint8Array;
    encryptLast(chunk: Uint8Array): Uint8Array;
    free(): void;
  };
  VaultDecryptor: new (key: Uint8Array, header: Uint8Array) => {
    decryptNext(sealed: Uint8Array): Uint8Array;
    decryptLast(sealed: Uint8Array): Uint8Array;
    free(): void;
  };
}

declare function wasm_bindgen(wasmUrl: string): Promise<unknown>;

let wasm: VaultWasm | null = null;
let loading: Promise<VaultWasm> | null = null;

/** Tests (and any non-browser host) hand in an already-initialised module. */
export function useVaultWasm(module: VaultWasm | null): void {
  wasm = module;
  loading = null;
}

/** Loads the shared pzdb WASM module in the page (same script the Yjs codec uses). */
export function loadVaultWasm(): Promise<VaultWasm> {
  if (wasm) return Promise.resolve(wasm);
  if (loading) return loading;
  loading = (async () => {
    if (typeof document === 'undefined') {
      throw new Error('vault encryption needs a browser (the WASM module is loaded with a <script> tag)');
    }
    // The glue script declares `let wasm_bindgen`, which is a global binding but NOT a property of
    // globalThis, so it must be tested by name (otherwise the script would be added twice).
    if (typeof wasm_bindgen === 'undefined') {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/wasm/pzdb/pzdb_wasm.js';
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('failed to load the pzdb WASM glue script'));
        document.head.appendChild(script);
      });
    }
    await wasm_bindgen('/wasm/pzdb/pzdb_wasm_bg.wasm');
    const mod = wasm_bindgen as unknown as VaultWasm;
    if (typeof mod.encryptBlob !== 'function') {
      throw new Error('the loaded WASM module has no vault cipher — it needs rebuilding (wasm-pzdb)');
    }
    wasm = mod;
    return mod;
  })().catch((err) => {
    loading = null; // allow a retry after a transient failure
    throw err;
  });
  return loading;
}

// ── keys and randomness ─────────────────────────────────────────────────

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** A fresh random 256-bit vault key. Store it safely: without it the files cannot be read. */
export function generateVaultKey(): Uint8Array {
  return randomBytes(VAULT_KEY_BYTES);
}

function checkKey(key: Uint8Array): void {
  if (key.length !== VAULT_KEY_BYTES) throw new Error(`the vault key must be ${VAULT_KEY_BYTES} bytes, got ${key.length}`);
}

// ── inspecting ──────────────────────────────────────────────────────────

/** True when the bytes start with the encrypted-blob header. Needs no WASM. */
export function isEncryptedBytes(data: Uint8Array): boolean {
  return data.length >= MAGIC.length && MAGIC.every((b, i) => data[i] === b);
}

export async function isEncryptedBlob(blob: Blob): Promise<boolean> {
  return isEncryptedBytes(new Uint8Array(await blob.slice(0, MAGIC.length).arrayBuffer()));
}

/** The size of the original file behind an encrypted blob of `sealedSize` bytes. */
export function plainSizeOfSealed(sealedSize: number, chunkSize = 64 * 1024): number {
  const body = Math.max(0, sealedSize - HEADER_BYTES);
  const chunks = Math.max(1, Math.ceil(body / (chunkSize + TAG_BYTES)));
  return Math.max(0, body - chunks * TAG_BYTES);
}

/**
 * Size an encrypted blob will have for `plainSize` bytes: the header, the data, and
 * one 16-byte tag per chunk. An empty file is still one (empty) sealed chunk, and a
 * file that is an exact multiple of the chunk size has no extra empty chunk.
 */
export function encryptedSize(plainSize: number, chunkSize = 64 * 1024): number {
  const chunks = Math.max(1, Math.ceil(plainSize / chunkSize));
  return HEADER_BYTES + plainSize + chunks * TAG_BYTES;
}

// ── whole buffers ───────────────────────────────────────────────────────

export async function encryptBytes(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  checkKey(key);
  const w = await loadVaultWasm();
  return w.encryptBlob(key, randomBytes(PREFIX_BYTES), data);
}

/** Throws if the key is wrong or the data was changed, cut short or reordered. */
export async function decryptBytes(key: Uint8Array, sealed: Uint8Array): Promise<Uint8Array> {
  checkKey(key);
  const w = await loadVaultWasm();
  return w.decryptBlob(key, sealed);
}

// ── Blobs, one chunk at a time ──────────────────────────────────────────

async function readSlice(blob: Blob, start: number, length: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(start, Math.min(start + length, blob.size)).arrayBuffer());
}

/**
 * Encrypts a Blob in 64 KiB pieces, so only one plaintext chunk is in memory at a
 * time (the encrypted parts are collected into the returned Blob).
 */
export async function encryptBlob(key: Uint8Array, blob: Blob): Promise<Blob> {
  checkKey(key);
  const w = await loadVaultWasm();
  const chunk = w.vaultChunkSize();
  const enc = new w.VaultEncryptor(key, randomBytes(PREFIX_BYTES));
  try {
    const parts: BlobPart[] = [enc.header() as BlobPart];
    // Every chunk before the last is exactly `chunk` bytes. The last one may be a
    // full chunk, so a chunk is "last" when nothing follows it.
    let offset = 0;
    while (blob.size - offset > chunk) {
      parts.push(enc.encryptNext(await readSlice(blob, offset, chunk)) as BlobPart);
      offset += chunk;
    }
    parts.push(enc.encryptLast(await readSlice(blob, offset, chunk)) as BlobPart);
    return new Blob(parts, { type: 'application/octet-stream' });
  } finally {
    enc.free();
  }
}

/** Decrypts a Blob made by `encryptBlob` (or by the Rust cipher). Throws on a wrong key or altered data. */
export async function decryptBlob(key: Uint8Array, sealed: Blob, type = 'application/octet-stream'): Promise<Blob> {
  checkKey(key);
  const w = await loadVaultWasm();
  const header = await readSlice(sealed, 0, HEADER_BYTES);
  // Same order as the Rust cipher: first "is this one of ours?", then "is it complete?".
  if (!isEncryptedBytes(header)) throw new Error('not an encrypted blob (missing PRZMAE01 header)');
  if (sealed.size < HEADER_BYTES + TAG_BYTES) throw new Error('the encrypted blob is too short');

  const dec = new w.VaultDecryptor(key, header);
  try {
    const sealedChunk = w.vaultChunkSize() + TAG_BYTES;
    const parts: BlobPart[] = [];
    let offset = HEADER_BYTES;
    while (sealed.size - offset > sealedChunk) {
      parts.push(dec.decryptNext(await readSlice(sealed, offset, sealedChunk)) as BlobPart);
      offset += sealedChunk;
    }
    parts.push(dec.decryptLast(await readSlice(sealed, offset, sealedChunk)) as BlobPart);
    return new Blob(parts, { type });
  } finally {
    dec.free();
  }
}
