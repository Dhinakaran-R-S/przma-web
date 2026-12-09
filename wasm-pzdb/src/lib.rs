use wasm_bindgen::prelude::*;

pub mod vault_cipher;

/// Incremental BLAKE3 hasher exposed to JS — mirrors the `hasher.update()` /
/// `hasher.digest()` shape that hash-worker.ts already uses with
/// @noble/hashes, so swapping the implementation needs no change to the
/// chunking/progress logic around it, only the hasher itself.
#[wasm_bindgen]
pub struct Blake3Hasher {
    inner: blake3::Hasher,
}

#[wasm_bindgen]
impl Blake3Hasher {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Blake3Hasher {
        Blake3Hasher { inner: blake3::Hasher::new() }
    }

    /// Feed one chunk's bytes into the running hash. Called once per chunk,
    /// same chunking loop as before — only this call itself moved from
    /// JS-interpreted to compiled-WASM BLAKE3.
    pub fn update(&mut self, data: &[u8]) {
        self.inner.update(data);
    }

    /// Finalizes and returns the 32-byte digest as lowercase hex — matching
    /// the exact `toHex()` format the rest of pzdb (cas.ts, hash-blob.ts)
    /// already expects, so no caller-side format change is needed.
    #[wasm_bindgen(js_name = finalizeHex)]
    pub fn finalize_hex(&self) -> String {
        self.inner.finalize().to_hex().to_string()
    }
}

impl Default for Blake3Hasher {
    fn default() -> Self {
        Self::new()
    }
}

/// One-shot hash for small buffers that don't need the chunked/incremental
/// path at all — avoids the (tiny) overhead of constructing a Hasher object
/// from JS for single-call sites like cas.ts's `blake3(bytes)` on small puts.
#[wasm_bindgen(js_name = hashHex)]
pub fn hash_hex(data: &[u8]) -> String {
    blake3::hash(data).to_hex().to_string()
}

/// Byte array -> base64 string. Replaces yjs-codec.ts's manual
/// `String.fromCharCode` loop (one JS call per byte, plus the intermediate
/// "binary string" it has to build before calling `btoa`) with a single
/// direct conversion.
#[wasm_bindgen(js_name = base64Encode)]
pub fn base64_encode(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(data)
}

/// base64 string -> byte array. Replaces the paired `atob` + per-byte
/// `charCodeAt` loop in yjs-codec.ts. Returns an empty Vec on malformed
/// input rather than throwing — the caller (applyEncodedYDocState) already
/// hands whatever it gets straight to Y.applyUpdate, which will itself
/// reject a zero-length/invalid update, so there's no silent-corruption
/// risk from flattening the error here.
#[wasm_bindgen(js_name = base64Decode)]
pub fn base64_decode(data: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(data).unwrap_or_default()
}
