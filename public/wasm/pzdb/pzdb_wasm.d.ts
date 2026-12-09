declare namespace wasm_bindgen {
    /* tslint:disable */
    /* eslint-disable */

    /**
     * Incremental BLAKE3 hasher exposed to JS — mirrors the `hasher.update()` /
     * `hasher.digest()` shape that hash-worker.ts already uses with
     * @noble/hashes, so swapping the implementation needs no change to the
     * chunking/progress logic around it, only the hasher itself.
     */
    export class Blake3Hasher {
        free(): void;
        [Symbol.dispose](): void;
        /**
         * Finalizes and returns the 32-byte digest as lowercase hex — matching
         * the exact `toHex()` format the rest of pzdb (cas.ts, hash-blob.ts)
         * already expects, so no caller-side format change is needed.
         */
        finalizeHex(): string;
        constructor();
        /**
         * Feed one chunk's bytes into the running hash. Called once per chunk,
         * same chunking loop as before — only this call itself moved from
         * JS-interpreted to compiled-WASM BLAKE3.
         */
        update(data: Uint8Array | number[]): void;
    }

    export class VaultDecryptor {
        free(): void;
        [Symbol.dispose](): void;
        decryptLast(sealed: Uint8Array | number[]): Uint8Array;
        decryptNext(sealed: Uint8Array | number[]): Uint8Array;
        constructor(key: Uint8Array | number[], header: Uint8Array | number[]);
    }

    export class VaultEncryptor {
        free(): void;
        [Symbol.dispose](): void;
        encryptLast(chunk: Uint8Array | number[]): Uint8Array;
        encryptNext(chunk: Uint8Array | number[]): Uint8Array;
        header(): Uint8Array;
        constructor(key: Uint8Array | number[], prefix: Uint8Array | number[]);
    }

    /**
     * base64 string -> byte array. Replaces the paired `atob` + per-byte
     * `charCodeAt` loop in yjs-codec.ts. Returns an empty Vec on malformed
     * input rather than throwing — the caller (applyEncodedYDocState) already
     * hands whatever it gets straight to Y.applyUpdate, which will itself
     * reject a zero-length/invalid update, so there's no silent-corruption
     * risk from flattening the error here.
     */
    export function base64Decode(data: string): Uint8Array;

    /**
     * Byte array -> base64 string. Replaces yjs-codec.ts's manual
     * `String.fromCharCode` loop (one JS call per byte, plus the intermediate
     * "binary string" it has to build before calling `btoa`) with a single
     * direct conversion.
     */
    export function base64Encode(data: Uint8Array | number[]): string;

    /**
     * Decrypts a whole blob. Throws if the key is wrong or the data was altered.
     */
    export function decryptBlob(key: Uint8Array | number[], data: Uint8Array | number[]): Uint8Array;

    /**
     * Encrypts a whole buffer. `prefix` is 19 fresh random bytes.
     */
    export function encryptBlob(key: Uint8Array | number[], prefix: Uint8Array | number[], plaintext: Uint8Array | number[]): Uint8Array;

    /**
     * One-shot hash for small buffers that don't need the chunked/incremental
     * path at all — avoids the (tiny) overhead of constructing a Hasher object
     * from JS for single-call sites like cas.ts's `blake3(bytes)` on small puts.
     */
    export function hashHex(data: Uint8Array | number[]): string;

    export function isEncryptedBlob(data: Uint8Array | number[]): boolean;

    /**
     * Size of one plaintext chunk (65536).
     */
    export function vaultChunkSize(): number;

}
declare type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

declare interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_blake3hasher_free: (a: number, b: number) => void;
    readonly __wbg_vaultdecryptor_free: (a: number, b: number) => void;
    readonly __wbg_vaultencryptor_free: (a: number, b: number) => void;
    readonly base64Decode: (a: number, b: number) => [number, number];
    readonly base64Encode: (a: number, b: number) => [number, number];
    readonly blake3hasher_finalizeHex: (a: number) => [number, number];
    readonly blake3hasher_new: () => number;
    readonly blake3hasher_update: (a: number, b: number, c: number) => void;
    readonly decryptBlob: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly encryptBlob: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly hashHex: (a: number, b: number) => [number, number];
    readonly isEncryptedBlob: (a: number, b: number) => number;
    readonly vaultChunkSize: () => number;
    readonly vaultdecryptor_decryptLast: (a: number, b: number, c: number) => [number, number, number, number];
    readonly vaultdecryptor_decryptNext: (a: number, b: number, c: number) => [number, number, number, number];
    readonly vaultdecryptor_new: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly vaultencryptor_encryptLast: (a: number, b: number, c: number) => [number, number, number, number];
    readonly vaultencryptor_encryptNext: (a: number, b: number, c: number) => [number, number, number, number];
    readonly vaultencryptor_header: (a: number) => [number, number];
    readonly vaultencryptor_new: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

declare type SyncInitInput = BufferSource | WebAssembly.Module;

declare namespace wasm_bindgen {
    /**
     * Instantiates the given `module`, which can either be bytes or
     * a precompiled `WebAssembly.Module`.
     *
     * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
     *
     * @returns {InitOutput}
     */
    export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;
}

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
declare function wasm_bindgen (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
