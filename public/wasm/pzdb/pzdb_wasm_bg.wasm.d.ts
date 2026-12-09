/* tslint:disable */
/* eslint-disable */
export const memory: WebAssembly.Memory;
export const __wbg_blake3hasher_free: (a: number, b: number) => void;
export const __wbg_vaultdecryptor_free: (a: number, b: number) => void;
export const __wbg_vaultencryptor_free: (a: number, b: number) => void;
export const base64Decode: (a: number, b: number) => [number, number];
export const base64Encode: (a: number, b: number) => [number, number];
export const blake3hasher_finalizeHex: (a: number) => [number, number];
export const blake3hasher_new: () => number;
export const blake3hasher_update: (a: number, b: number, c: number) => void;
export const decryptBlob: (a: number, b: number, c: number, d: number) => [number, number, number, number];
export const encryptBlob: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
export const hashHex: (a: number, b: number) => [number, number];
export const isEncryptedBlob: (a: number, b: number) => number;
export const vaultChunkSize: () => number;
export const vaultdecryptor_decryptLast: (a: number, b: number, c: number) => [number, number, number, number];
export const vaultdecryptor_decryptNext: (a: number, b: number, c: number) => [number, number, number, number];
export const vaultdecryptor_new: (a: number, b: number, c: number, d: number) => [number, number, number];
export const vaultencryptor_encryptLast: (a: number, b: number, c: number) => [number, number, number, number];
export const vaultencryptor_encryptNext: (a: number, b: number, c: number) => [number, number, number, number];
export const vaultencryptor_header: (a: number) => [number, number];
export const vaultencryptor_new: (a: number, b: number, c: number, d: number) => [number, number, number];
export const __wbindgen_externrefs: WebAssembly.Table;
export const __wbindgen_malloc: (a: number, b: number) => number;
export const __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
export const __wbindgen_free: (a: number, b: number, c: number) => void;
export const __externref_table_dealloc: (a: number) => void;
export const __wbindgen_start: () => void;
