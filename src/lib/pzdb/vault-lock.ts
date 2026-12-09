/**
 * vault-lock.ts
 * ─────────────
 * Where the vault encryption key lives, and who can use it.
 *
 *   vault key  random 256-bit, made once. Encrypts the files (see vault-cipher.ts).
 *   passphrase chosen by the person, never stored. PBKDF2-SHA256 (600 000 rounds)
 *              turns it into a second key that only wraps (AES-GCM) the vault key.
 *   stored     in this browser: salt, nonce, the WRAPPED vault key and a
 *              fingerprint (SHA-256 of the key). None of it opens a file without
 *              the passphrase or the recovery code.
 *   memory     the unwrapped key, only while the vault is unlocked. It is gone on
 *              lock, sign-out, reload or closing the tab.
 *   recovery   the vault key written as a code, shown ONCE at set-up. It is the
 *              only way back if the passphrase is forgotten, or on a new device.
 *
 * Lose both the passphrase and the recovery code and the encrypted files cannot
 * be read by anyone, including us. That is the point, and the screen says so.
 */

export const MIN_PASSPHRASE = 10;
const DEFAULT_ITERATIONS = 600_000;
const storageKey = (did: string) => `przma_vault_enc_${did}`;

interface VaultConfig {
  v: 1;
  iterations: number;
  salt: string; // base64
  iv: string; // base64
  wrapped: string; // base64, AES-GCM(vault key)
  fingerprint: string; // base64, SHA-256(vault key)
}

export class VaultLockedError extends Error {
  constructor() {
    super('The vault is locked. Unlock it with your passphrase to use encrypted files.');
    this.name = 'VaultLockedError';
  }
}

export class WrongPassphraseError extends Error {
  constructor(what = 'passphrase') {
    super(`That ${what} is not right.`);
    this.name = 'WrongPassphraseError';
  }
}

let current: { did: string; key: Uint8Array } | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

export function onVaultLockChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ── small helpers ───────────────────────────────────────────────────────

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const bytes = (u: Uint8Array) => u as unknown as BufferSource;

function readConfig(did: string): VaultConfig | null {
  try {
    const raw = globalThis.localStorage.getItem(storageKey(did));
    if (!raw) return null;
    const cfg = JSON.parse(raw) as VaultConfig;
    return cfg.v === 1 ? cfg : null;
  } catch {
    return null;
  }
}

function writeConfig(did: string, cfg: VaultConfig): void {
  try {
    globalThis.localStorage.setItem(storageKey(did), JSON.stringify(cfg));
  } catch {
    throw new Error('This browser will not save settings (private window or storage blocked), so encryption cannot be turned on here.');
  }
}

async function wrappingKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await globalThis.crypto.subtle.importKey('raw', bytes(new TextEncoder().encode(passphrase.normalize('NFKC'))), 'PBKDF2', false, ['deriveKey']);
  return globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bytes(salt), iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

const fingerprintOf = async (key: Uint8Array) => toB64(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes(key))));

async function seal(vaultKey: Uint8Array, passphrase: string, iterations: number): Promise<VaultConfig> {
  const salt = random(16);
  const iv = random(12);
  const kek = await wrappingKey(passphrase, salt, iterations);
  const wrapped = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: bytes(iv) }, kek, bytes(vaultKey)));
  return { v: 1, iterations, salt: toB64(salt), iv: toB64(iv), wrapped: toB64(wrapped), fingerprint: await fingerprintOf(vaultKey) };
}

function checkPassphrase(passphrase: string): void {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters. A few unrelated words work well.`);
}

// ── recovery code ───────────────────────────────────────────────────────

export function formatRecoveryCode(key: Uint8Array): string {
  const hex = Array.from(key, (b) => b.toString(16).padStart(2, '0')).join('');
  return hex.toUpperCase().match(/.{4}/g)!.join('-');
}

/** Accepts the code with or without dashes and spaces, in either case. Null when it is not one. */
export function parseRecoveryCode(code: string): Uint8Array | null {
  const hex = code.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  return Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
}

// ── public operations ───────────────────────────────────────────────────

export const isEncryptionConfigured = (did: string): boolean => readConfig(did) !== null;
export const isUnlocked = (did?: string): boolean => !!current && (did === undefined || current.did === did);
/** The unlocked vault key, or null while locked. */
export const getVaultKey = (): Uint8Array | null => current?.key ?? null;

export function lockVault(): void {
  if (!current) return;
  current.key.fill(0); // do not leave the key lying in memory
  current = null;
  changed();
}

export interface SetupOptions {
  /** Tests only: fewer rounds so they run quickly. */
  iterations?: number;
}

/** Turns encryption on. Returns the recovery code, which is not stored anywhere. */
export async function setupEncryption(did: string, passphrase: string, opts: SetupOptions = {}): Promise<{ recoveryCode: string }> {
  checkPassphrase(passphrase);
  if (readConfig(did)) throw new Error('Encryption is already on for this account.');
  const key = random(32);
  writeConfig(did, await seal(key, passphrase, opts.iterations ?? DEFAULT_ITERATIONS));
  current = { did, key };
  changed();
  return { recoveryCode: formatRecoveryCode(key) };
}

export async function unlockVault(did: string, passphrase: string): Promise<void> {
  const cfg = readConfig(did);
  if (!cfg) throw new Error('Encryption is not set up in this browser.');
  const kek = await wrappingKey(passphrase, fromB64(cfg.salt), cfg.iterations);
  let key: Uint8Array;
  try {
    key = new Uint8Array(
      await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(fromB64(cfg.iv)) }, kek, bytes(fromB64(cfg.wrapped)))
    );
  } catch {
    throw new WrongPassphraseError();
  }
  current = { did, key };
  changed();
}

/**
 * Opens the vault with the recovery code and sets a new passphrase. Used when the
 * passphrase is forgotten, or on a new device.
 *
 * Where this browser already knows the key's fingerprint, a wrong code is refused.
 * On a new device there is nothing to compare with, so the caller can pass `verify`
 * (for example: try to open one encrypted file) to refuse a wrong code.
 */
export async function recoverVault(
  did: string,
  recoveryCode: string,
  newPassphrase: string,
  opts: SetupOptions & { verify?: (key: Uint8Array) => Promise<boolean> } = {}
): Promise<void> {
  checkPassphrase(newPassphrase);
  const key = parseRecoveryCode(recoveryCode);
  if (!key) throw new Error('A recovery code is 64 letters and numbers (0-9, A-F). Check for missing characters.');
  const cfg = readConfig(did);
  if (cfg && cfg.fingerprint !== (await fingerprintOf(key))) throw new WrongPassphraseError('recovery code');
  if (!cfg && opts.verify && !(await opts.verify(key))) throw new WrongPassphraseError('recovery code');
  writeConfig(did, await seal(key, newPassphrase, opts.iterations ?? DEFAULT_ITERATIONS));
  current = { did, key };
  changed();
}
