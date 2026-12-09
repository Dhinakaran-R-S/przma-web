# wasm-pzdb

Rust compiled to WebAssembly for the browser. One module, loaded by the page and by the hash worker.

| Export | What it does | Used by |
|---|---|---|
| `Blake3Hasher`, `hashHex` | BLAKE3 content hashing | `hash-worker.ts`, `cas.ts` |
| `base64Encode`, `base64Decode` | fast base64 | `yjs-codec.ts` |
| `encryptBlob`, `decryptBlob`, `VaultEncryptor`, `VaultDecryptor`, `isEncryptedBlob`, `vaultChunkSize` | at-rest vault encryption (`src/vault_cipher.rs`) | `src/lib/pzdb/vault-cipher.ts` (not wired into uploads yet) |

## The cipher and its compatibility promise

`src/vault_cipher.rs` writes and reads **the same format as the Rust desktop/mobile cipher**
(`przma-platform/src/crypto.rs`):

```
PRZMAE01 (8) | random nonce prefix (19) | 64 KiB XChaCha20-Poly1305 STREAM chunks (+16-byte tag each)
```

Compatibility is checked, not assumed:

* `tests/fixtures/ref_*.enc` were written by the **original** Rust cipher (key = 32 x `0x07`). The unit tests
  and the TypeScript tests both open them. If either fails, browser files and desktop/mobile files are no
  longer interchangeable.
* When the format was first brought in, both directions were checked at 10 sizes around every chunk
  boundary (original encrypts / browser decrypts, and the reverse), and the plaintext BLAKE3 hash matched.

The 19-byte prefix is supplied by the caller (`crypto.getRandomValues`), so the module needs no
random-number source. **A prefix must never be reused with the same key.** `vault-cipher.ts` always draws a fresh one.

## Test

```bash
cd wasm-pzdb
cargo test --lib          # native; no browser needed
```

## Rebuild the browser module

The browser loads the committed output in `public/wasm/pzdb/`. After changing any Rust here, rebuild it:

```bash
# one-time setup
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked   # must match the wasm-bindgen version in Cargo.lock

# every time
cd wasm-pzdb
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen target/wasm32-unknown-unknown/release/pzdb_wasm.wasm --target no-modules --out-dir ../public/wasm/pzdb
```

`--target no-modules` matters: the hash worker loads it with `importScripts`, which cannot use ES modules.

Then run `npx vitest run src/lib/pzdb/vault-cipher.test.ts` from the project root. Those tests load the built
file and fail with a clear message if it is stale.

## Not done on purpose

Encryption is **not** switched on for uploads. That needs decisions about where the key lives, what happens
when it is lost, how circle members get it, and which server features (indexing, previews) stop working on
ciphertext. See `src/lib/pzdb/vault-cipher.ts` for the engine.
