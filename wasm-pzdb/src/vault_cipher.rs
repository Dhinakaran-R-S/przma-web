//! At-rest encryption for private vault blobs, compiled to WASM for the browser.
//!
//! This is the SAME on-disk format as `przma-platform/src/crypto.rs` (the Rust
//! desktop/mobile cipher), so a blob written by one side can be read by the other
//! when they share the key:
//!
//! ```text
//!   [ MAGIC "PRZMAE01" (8) ][ stream nonce prefix (19) ][ AEAD chunk ]...
//! ```
//!
//! * Cipher: XChaCha20-Poly1305 in the STREAM (BE32) construction.
//! * Each plaintext chunk is 64 KiB; each ciphertext chunk is 64 KiB + 16 (tag).
//! * The final chunk is sealed as "last" (it may be empty for an empty file), so
//!   truncating, reordering or dropping chunks makes decryption fail.
//! * The key is 32 bytes and comes from the caller. It never appears in the blob.
//! * The content id of an encrypted blob stays the BLAKE3 hash of the PLAINTEXT,
//!   so deduplication works on content, not on ciphertext (see `hashHex`).
//!
//! The 19 random prefix bytes are supplied by the caller (JavaScript's
//! `crypto.getRandomValues`), so this module needs no random-number source and
//! behaves identically on every platform. A prefix must NEVER be reused with the
//! same key; the helper in `vault-cipher.ts` always draws a fresh one.
//!
//! The pure-Rust functions below carry the logic and are covered by native tests;
//! the `#[wasm_bindgen]` wrappers at the bottom only translate errors for JS.

use chacha20poly1305::aead::stream::{DecryptorBE32, EncryptorBE32};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305};
use wasm_bindgen::prelude::*;

/// Identifies an encrypted blob. Plaintext blobs never start with this.
pub const ENC_MAGIC: &[u8; 8] = b"PRZMAE01";
/// Plaintext chunk size (64 KiB).
pub const CHUNK_SIZE: usize = 64 * 1024;
pub const TAG_SIZE: usize = 16;
/// XChaCha20's nonce is 24 bytes; STREAM-BE32 reserves 5, leaving 19 for the prefix.
pub const NONCE_PREFIX_LEN: usize = 19;
pub const KEY_LEN: usize = 32;
/// Magic + prefix.
pub const HEADER_LEN: usize = 8 + NONCE_PREFIX_LEN;

#[derive(Debug, PartialEq, Eq)]
pub enum CipherError {
    BadKeyLength(usize),
    BadPrefixLength(usize),
    NotEncrypted,
    Truncated,
    BadChunkSize { expected: usize, got: usize },
    /// Wrong key, or the data was modified, cut short or reordered.
    Authentication,
    AlreadyFinished,
}

impl std::fmt::Display for CipherError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadKeyLength(n) => write!(f, "the key must be {KEY_LEN} bytes, got {n}"),
            Self::BadPrefixLength(n) => write!(f, "the nonce prefix must be {NONCE_PREFIX_LEN} bytes, got {n}"),
            Self::NotEncrypted => write!(f, "not an encrypted blob (missing PRZMAE01 header)"),
            Self::Truncated => write!(f, "the encrypted blob is too short"),
            Self::BadChunkSize { expected, got } => write!(f, "expected a chunk of {expected} bytes, got {got}"),
            Self::Authentication => write!(f, "decryption failed: wrong key, or the data was changed or cut short"),
            Self::AlreadyFinished => write!(f, "the stream was already finished"),
        }
    }
}

impl std::error::Error for CipherError {}

fn aead(key: &[u8]) -> Result<XChaCha20Poly1305, CipherError> {
    if key.len() != KEY_LEN {
        return Err(CipherError::BadKeyLength(key.len()));
    }
    Ok(XChaCha20Poly1305::new(key.into()))
}

fn check_prefix(prefix: &[u8]) -> Result<(), CipherError> {
    if prefix.len() != NONCE_PREFIX_LEN {
        return Err(CipherError::BadPrefixLength(prefix.len()));
    }
    Ok(())
}

/// True when `data` starts with the encrypted-blob magic.
pub fn is_encrypted(data: &[u8]) -> bool {
    data.len() >= ENC_MAGIC.len() && &data[..ENC_MAGIC.len()] == ENC_MAGIC
}

/// The 27-byte header for a stream: magic + prefix.
pub fn header(prefix: &[u8]) -> Result<Vec<u8>, CipherError> {
    check_prefix(prefix)?;
    let mut h = Vec::with_capacity(HEADER_LEN);
    h.extend_from_slice(ENC_MAGIC);
    h.extend_from_slice(prefix);
    Ok(h)
}

/// Encrypts a whole buffer. Output = header + sealed chunks.
pub fn encrypt(key: &[u8], prefix: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, CipherError> {
    let cipher = aead(key)?;
    check_prefix(prefix)?;

    let chunks = plaintext.len() / CHUNK_SIZE + 1;
    let mut out = Vec::with_capacity(HEADER_LEN + plaintext.len() + chunks * TAG_SIZE);
    out.extend_from_slice(ENC_MAGIC);
    out.extend_from_slice(prefix);

    let mut enc = EncryptorBE32::from_aead(cipher, prefix.into());
    // The last chunk is the final slice, which may be a full chunk; an empty
    // plaintext is one empty "last" chunk. This is exactly what the Rust side does.
    let mut rest = plaintext;
    loop {
        if rest.len() > CHUNK_SIZE {
            let (head, tail) = rest.split_at(CHUNK_SIZE);
            out.extend_from_slice(&enc.encrypt_next(head).map_err(|_| CipherError::Authentication)?);
            rest = tail;
        } else {
            out.extend_from_slice(&enc.encrypt_last(rest).map_err(|_| CipherError::Authentication)?);
            return Ok(out);
        }
    }
}

/// Decrypts a whole blob written by `encrypt` (or by the Rust `VaultCipher`).
pub fn decrypt(key: &[u8], data: &[u8]) -> Result<Vec<u8>, CipherError> {
    let cipher = aead(key)?;
    if !is_encrypted(data) {
        return Err(CipherError::NotEncrypted);
    }
    // A valid blob has at least the header and one (possibly empty) sealed chunk.
    if data.len() < HEADER_LEN + TAG_SIZE {
        return Err(CipherError::Truncated);
    }
    let prefix = &data[ENC_MAGIC.len()..HEADER_LEN];
    let mut dec = DecryptorBE32::from_aead(cipher, prefix.into());

    let sealed = CHUNK_SIZE + TAG_SIZE;
    let mut rest = &data[HEADER_LEN..];
    let mut out = Vec::with_capacity(rest.len());
    loop {
        if rest.len() > sealed {
            let (head, tail) = rest.split_at(sealed);
            out.extend_from_slice(&dec.decrypt_next(head).map_err(|_| CipherError::Authentication)?);
            rest = tail;
        } else {
            out.extend_from_slice(&dec.decrypt_last(rest).map_err(|_| CipherError::Authentication)?);
            return Ok(out);
        }
    }
}

/// Incremental encryption for files too large to hold in memory.
///
/// Feed exactly `CHUNK_SIZE` bytes to `encrypt_next` for every chunk but the
/// last, then call `encrypt_last` once with whatever remains (0..=CHUNK_SIZE
/// bytes). Because the final chunk must be known, read one chunk ahead.
pub struct StreamEncryptor {
    inner: Option<EncryptorBE32<XChaCha20Poly1305>>,
    header: Vec<u8>,
}

impl StreamEncryptor {
    pub fn new(key: &[u8], prefix: &[u8]) -> Result<Self, CipherError> {
        let cipher = aead(key)?;
        let header = header(prefix)?;
        Ok(Self { inner: Some(EncryptorBE32::from_aead(cipher, prefix.into())), header })
    }

    /// Magic + prefix; write this once, before the first chunk.
    pub fn header(&self) -> Vec<u8> {
        self.header.clone()
    }

    pub fn encrypt_next(&mut self, chunk: &[u8]) -> Result<Vec<u8>, CipherError> {
        if chunk.len() != CHUNK_SIZE {
            return Err(CipherError::BadChunkSize { expected: CHUNK_SIZE, got: chunk.len() });
        }
        let enc = self.inner.as_mut().ok_or(CipherError::AlreadyFinished)?;
        enc.encrypt_next(chunk).map_err(|_| CipherError::Authentication)
    }

    pub fn encrypt_last(&mut self, chunk: &[u8]) -> Result<Vec<u8>, CipherError> {
        if chunk.len() > CHUNK_SIZE {
            return Err(CipherError::BadChunkSize { expected: CHUNK_SIZE, got: chunk.len() });
        }
        let enc = self.inner.take().ok_or(CipherError::AlreadyFinished)?;
        enc.encrypt_last(chunk).map_err(|_| CipherError::Authentication)
    }
}

/// Incremental decryption, mirror of `StreamEncryptor`: `decrypt_next` for every
/// sealed chunk but the last (each exactly `CHUNK_SIZE + 16` bytes), then
/// `decrypt_last` for the final one (16..=CHUNK_SIZE + 16 bytes).
pub struct StreamDecryptor {
    inner: Option<DecryptorBE32<XChaCha20Poly1305>>,
}

impl StreamDecryptor {
    /// `header` is the first 27 bytes of the blob.
    pub fn new(key: &[u8], header: &[u8]) -> Result<Self, CipherError> {
        let cipher = aead(key)?;
        if header.len() < HEADER_LEN {
            return Err(CipherError::Truncated);
        }
        if !is_encrypted(header) {
            return Err(CipherError::NotEncrypted);
        }
        let prefix = &header[ENC_MAGIC.len()..HEADER_LEN];
        Ok(Self { inner: Some(DecryptorBE32::from_aead(cipher, prefix.into())) })
    }

    pub fn decrypt_next(&mut self, sealed: &[u8]) -> Result<Vec<u8>, CipherError> {
        if sealed.len() != CHUNK_SIZE + TAG_SIZE {
            return Err(CipherError::BadChunkSize { expected: CHUNK_SIZE + TAG_SIZE, got: sealed.len() });
        }
        let dec = self.inner.as_mut().ok_or(CipherError::AlreadyFinished)?;
        dec.decrypt_next(sealed).map_err(|_| CipherError::Authentication)
    }

    pub fn decrypt_last(&mut self, sealed: &[u8]) -> Result<Vec<u8>, CipherError> {
        let dec = self.inner.take().ok_or(CipherError::AlreadyFinished)?;
        dec.decrypt_last(sealed).map_err(|_| CipherError::Authentication)
    }
}

// ── JavaScript surface ──────────────────────────────────────────────────────

fn js(e: CipherError) -> JsError {
    JsError::new(&e.to_string())
}

/// Size of one plaintext chunk (65536).
#[wasm_bindgen(js_name = vaultChunkSize)]
pub fn vault_chunk_size() -> usize {
    CHUNK_SIZE
}

#[wasm_bindgen(js_name = isEncryptedBlob)]
pub fn is_encrypted_blob(data: &[u8]) -> bool {
    is_encrypted(data)
}

/// Encrypts a whole buffer. `prefix` is 19 fresh random bytes.
#[wasm_bindgen(js_name = encryptBlob)]
pub fn encrypt_blob(key: &[u8], prefix: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, JsError> {
    encrypt(key, prefix, plaintext).map_err(js)
}

/// Decrypts a whole blob. Throws if the key is wrong or the data was altered.
#[wasm_bindgen(js_name = decryptBlob)]
pub fn decrypt_blob(key: &[u8], data: &[u8]) -> Result<Vec<u8>, JsError> {
    decrypt(key, data).map_err(js)
}

#[wasm_bindgen(js_name = VaultEncryptor)]
pub struct JsVaultEncryptor {
    inner: StreamEncryptor,
}

#[wasm_bindgen(js_class = VaultEncryptor)]
impl JsVaultEncryptor {
    #[wasm_bindgen(constructor)]
    pub fn new(key: &[u8], prefix: &[u8]) -> Result<JsVaultEncryptor, JsError> {
        StreamEncryptor::new(key, prefix).map(|inner| JsVaultEncryptor { inner }).map_err(js)
    }

    pub fn header(&self) -> Vec<u8> {
        self.inner.header()
    }

    #[wasm_bindgen(js_name = encryptNext)]
    pub fn encrypt_next(&mut self, chunk: &[u8]) -> Result<Vec<u8>, JsError> {
        self.inner.encrypt_next(chunk).map_err(js)
    }

    #[wasm_bindgen(js_name = encryptLast)]
    pub fn encrypt_last(&mut self, chunk: &[u8]) -> Result<Vec<u8>, JsError> {
        self.inner.encrypt_last(chunk).map_err(js)
    }
}

#[wasm_bindgen(js_name = VaultDecryptor)]
pub struct JsVaultDecryptor {
    inner: StreamDecryptor,
}

#[wasm_bindgen(js_class = VaultDecryptor)]
impl JsVaultDecryptor {
    #[wasm_bindgen(constructor)]
    pub fn new(key: &[u8], header: &[u8]) -> Result<JsVaultDecryptor, JsError> {
        StreamDecryptor::new(key, header).map(|inner| JsVaultDecryptor { inner }).map_err(js)
    }

    #[wasm_bindgen(js_name = decryptNext)]
    pub fn decrypt_next(&mut self, sealed: &[u8]) -> Result<Vec<u8>, JsError> {
        self.inner.decrypt_next(sealed).map_err(js)
    }

    #[wasm_bindgen(js_name = decryptLast)]
    pub fn decrypt_last(&mut self, sealed: &[u8]) -> Result<Vec<u8>, JsError> {
        self.inner.decrypt_last(sealed).map_err(js)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; 32] = [7u8; 32];
    const PREFIX: [u8; 19] = [3u8; 19];

    fn pattern(n: usize) -> Vec<u8> {
        (0..n).map(|i| (i % 251) as u8).collect()
    }

    #[test]
    fn round_trips_at_every_chunk_boundary() {
        for n in [0, 1, 19, CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1, 2 * CHUNK_SIZE, 2 * CHUNK_SIZE + 5, 200 * 1024] {
            let plain = pattern(n);
            let sealed = encrypt(&KEY, &PREFIX, &plain).unwrap();
            assert!(is_encrypted(&sealed), "size {n}");
            assert_eq!(decrypt(&KEY, &sealed).unwrap(), plain, "size {n}");
        }
    }

    #[test]
    fn output_layout_is_header_then_sealed_chunks() {
        let sealed = encrypt(&KEY, &PREFIX, &pattern(CHUNK_SIZE + 10)).unwrap();
        assert_eq!(&sealed[..8], b"PRZMAE01");
        assert_eq!(&sealed[8..27], &PREFIX);
        // two chunks: a full one (+tag) and a 10-byte one (+tag)
        assert_eq!(sealed.len(), 27 + (CHUNK_SIZE + 16) + (10 + 16));
        // an empty file is one sealed empty chunk: just the tag
        assert_eq!(encrypt(&KEY, &PREFIX, b"").unwrap().len(), 27 + 16);
    }

    #[test]
    fn ciphertext_hides_the_plaintext() {
        let plain = b"hello private vault".to_vec();
        let sealed = encrypt(&KEY, &PREFIX, &plain).unwrap();
        assert!(!sealed.windows(plain.len()).any(|w| w == plain.as_slice()));
    }

    #[test]
    fn a_different_prefix_gives_different_ciphertext() {
        let a = encrypt(&KEY, &[1u8; 19], b"same data").unwrap();
        let b = encrypt(&KEY, &[2u8; 19], b"same data").unwrap();
        assert_ne!(a[27..], b[27..]);
    }

    #[test]
    fn the_wrong_key_is_rejected() {
        let sealed = encrypt(&KEY, &PREFIX, b"secret").unwrap();
        assert_eq!(decrypt(&[9u8; 32], &sealed), Err(CipherError::Authentication));
    }

    #[test]
    fn any_changed_byte_is_rejected() {
        let sealed = encrypt(&KEY, &PREFIX, &pattern(CHUNK_SIZE + 100)).unwrap();
        for at in [27, 100, CHUNK_SIZE + 20, sealed.len() - 1] {
            let mut bad = sealed.clone();
            bad[at] ^= 1;
            assert_eq!(decrypt(&KEY, &bad), Err(CipherError::Authentication), "flip at {at}");
        }
    }

    #[test]
    fn a_flipped_prefix_is_rejected() {
        let mut sealed = encrypt(&KEY, &PREFIX, b"secret").unwrap();
        sealed[10] ^= 1;
        assert_eq!(decrypt(&KEY, &sealed), Err(CipherError::Authentication));
    }

    #[test]
    fn dropping_the_last_chunk_is_detected() {
        // two chunks; cut the tail so the first chunk is the end of the data
        let sealed = encrypt(&KEY, &PREFIX, &pattern(CHUNK_SIZE + 50)).unwrap();
        let cut = &sealed[..27 + CHUNK_SIZE + 16];
        assert_eq!(decrypt(&KEY, cut), Err(CipherError::Authentication));
    }

    #[test]
    fn reordered_chunks_are_detected() {
        let sealed = encrypt(&KEY, &PREFIX, &pattern(3 * CHUNK_SIZE)).unwrap();
        let sc = CHUNK_SIZE + 16;
        let mut swapped = sealed[..27].to_vec();
        swapped.extend_from_slice(&sealed[27 + sc..27 + 2 * sc]);
        swapped.extend_from_slice(&sealed[27..27 + sc]);
        swapped.extend_from_slice(&sealed[27 + 2 * sc..]);
        assert_eq!(decrypt(&KEY, &swapped), Err(CipherError::Authentication));
    }

    #[test]
    fn bad_inputs_are_named_not_guessed() {
        assert_eq!(decrypt(&KEY, b"plain text, not encrypted at all"), Err(CipherError::NotEncrypted));
        assert_eq!(decrypt(&KEY, b"PRZMAE01short"), Err(CipherError::Truncated));
        assert_eq!(encrypt(&[1u8; 31], &PREFIX, b"x"), Err(CipherError::BadKeyLength(31)));
        assert_eq!(encrypt(&KEY, &[1u8; 18], b"x"), Err(CipherError::BadPrefixLength(18)));
        assert_eq!(decrypt(&[1u8; 16], &encrypt(&KEY, &PREFIX, b"x").unwrap()), Err(CipherError::BadKeyLength(16)));
        assert!(!is_encrypted(b"PRZMAE0"));
        assert!(!is_encrypted(b""));
    }

    #[test]
    fn streaming_matches_the_one_shot_format() {
        let plain = pattern(2 * CHUNK_SIZE + 123);
        let mut enc = StreamEncryptor::new(&KEY, &PREFIX).unwrap();
        let mut out = enc.header();
        out.extend(enc.encrypt_next(&plain[..CHUNK_SIZE]).unwrap());
        out.extend(enc.encrypt_next(&plain[CHUNK_SIZE..2 * CHUNK_SIZE]).unwrap());
        out.extend(enc.encrypt_last(&plain[2 * CHUNK_SIZE..]).unwrap());
        assert_eq!(out, encrypt(&KEY, &PREFIX, &plain).unwrap());

        let mut dec = StreamDecryptor::new(&KEY, &out[..27]).unwrap();
        let sc = CHUNK_SIZE + 16;
        let mut back = dec.decrypt_next(&out[27..27 + sc]).unwrap();
        back.extend(dec.decrypt_next(&out[27 + sc..27 + 2 * sc]).unwrap());
        back.extend(dec.decrypt_last(&out[27 + 2 * sc..]).unwrap());
        assert_eq!(back, plain);
    }

    #[test]
    fn a_stream_cannot_be_used_after_it_finishes_and_wrong_sizes_are_refused() {
        let mut enc = StreamEncryptor::new(&KEY, &PREFIX).unwrap();
        assert_eq!(enc.encrypt_next(b"short"), Err(CipherError::BadChunkSize { expected: CHUNK_SIZE, got: 5 }));
        assert_eq!(enc.encrypt_last(&vec![0u8; CHUNK_SIZE + 1]), Err(CipherError::BadChunkSize { expected: CHUNK_SIZE, got: CHUNK_SIZE + 1 }));
        enc.encrypt_last(b"done").unwrap();
        assert_eq!(enc.encrypt_last(b"again"), Err(CipherError::AlreadyFinished));
        assert_eq!(enc.encrypt_next(&vec![0u8; CHUNK_SIZE]), Err(CipherError::AlreadyFinished));

        let mut dec = StreamDecryptor::new(&KEY, &header(&PREFIX).unwrap()).unwrap();
        assert!(matches!(dec.decrypt_next(b"nope"), Err(CipherError::BadChunkSize { .. })));
    }

    /// Blobs produced by the ORIGINAL Rust cipher (przma-platform/src/crypto.rs,
    /// key = 32 x 0x07). If this ever fails, browser files and desktop/mobile
    /// files have stopped being interchangeable.
    #[test]
    fn reads_blobs_written_by_the_original_rust_cipher() {
        let empty = include_bytes!("../tests/fixtures/ref_empty.enc");
        let small = include_bytes!("../tests/fixtures/ref_small.enc");
        let multi = include_bytes!("../tests/fixtures/ref_multi.enc");
        assert_eq!(decrypt(&KEY, empty).unwrap(), Vec::<u8>::new());
        assert_eq!(decrypt(&KEY, small).unwrap(), pattern(19));
        assert_eq!(decrypt(&KEY, multi).unwrap(), pattern(131_073));
        // and the layout those blobs have is the layout this module writes
        assert_eq!(small.len(), encrypt(&KEY, &PREFIX, &pattern(19)).unwrap().len());
        assert_eq!(multi.len(), encrypt(&KEY, &PREFIX, &pattern(131_073)).unwrap().len());
    }

    #[test]
    fn a_stream_decryptor_rejects_a_non_header() {
        assert_eq!(StreamDecryptor::new(&KEY, b"too short").err(), Some(CipherError::Truncated));
        assert_eq!(StreamDecryptor::new(&KEY, &[0u8; 27]).err(), Some(CipherError::NotEncrypted));
    }
}
