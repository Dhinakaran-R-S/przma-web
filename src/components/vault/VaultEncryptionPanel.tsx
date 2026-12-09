'use client';

import { useCallback, useEffect, useState } from 'react';
import { canOpenWith, encryptExistingFiles, encryptionSummary } from '@/lib/pzdb/files-vault';
import { canOpenBackup } from '@/lib/pzdb/device-backup';
import { features } from '@/lib/features';
import {
  MIN_PASSPHRASE,
  isEncryptionConfigured,
  isUnlocked,
  lockVault,
  onVaultLockChange,
  recoverVault,
  setupEncryption,
  unlockVault,
} from '@/lib/pzdb/vault-lock';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

const SCOPE =
  'This encrypts the contents of files in your private vault. File names, notes, canvases, chat files and public (Commons) files are not encrypted.';

type Form = 'none' | 'setup' | 'recover';

/** Turn vault encryption on, unlock it, recover it, and encrypt files already there. */
export default function VaultEncryptionPanel({
  vault,
  did,
  fileCount,
  onChanged,
  iterations,
}: {
  vault: string;
  did: string;
  /** Changes when files are added or removed, so the counts are read again. */
  fileCount: number;
  /** Called after unlocking or encrypting, so the file list refreshes. */
  onChanged: () => void;
  /** Tests only. */
  iterations?: number;
}) {
  const [, setTick] = useState(0);
  const [summary, setSummary] = useState({ encrypted: 0, plain: 0 });
  const [form, setForm] = useState<Form>('none');
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const configured = isEncryptionConfigured(did);
  const unlocked = isUnlocked(did);

  const readSummary = useCallback(async () => {
    try {
      setSummary(await encryptionSummary(vault));
    } catch {
      /* the counts are a convenience; the panel still works without them */
    }
  }, [vault]);

  useEffect(() => onVaultLockChange(() => setTick((n) => n + 1)), []);
  useEffect(() => {
    void readSummary();
  }, [readSummary, fileCount, unlocked]);

  const reset = () => {
    setPass('');
    setAgain('');
    setCode('');
    setUnderstood(false);
    setError(null);
  };

  async function run(step: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await step();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const turnOn = () =>
    run(async () => {
      if (pass !== again) throw new Error('The two passphrases are not the same.');
      const { recoveryCode } = await setupEncryption(did, pass, { iterations });
      reset();
      setForm('none');
      setSaved(false);
      setRecoveryCode(recoveryCode);
      onChanged();
    });

  const unlock = () =>
    run(async () => {
      await unlockVault(did, pass);
      reset();
      onChanged();
    });

  const recover = () =>
    run(async () => {
      await recoverVault(did, code, pass, { iterations, verify: async (key) => (await canOpenWith(vault, key)) && (await canOpenBackup(key)) });
      reset();
      setForm('none');
      onChanged();
    });

  const encryptExisting = () =>
    run(async () => {
      const res = await encryptExistingFiles(vault);
      const parts = [`Encrypted ${res.encrypted} file(s) on this device.`];
      if (res.failed) parts.push(`${res.failed} could not be encrypted.`);
      if (res.alreadyOnServer) {
        parts.push(`${res.alreadyOnServer} had already been uploaded: the old unencrypted copy is still on the server and cannot be deleted from here.`);
      }
      setNote(parts.join(' '));
      await readSummary();
      onChanged();
    });

  // The recovery code is shown once, and the panel waits until it is saved.
  if (recoveryCode) {
    return (
      <section style={{ padding: '12px 15px' }} data-testid="recovery-code-panel">
        <strong>Save your recovery code now</strong>
        <p className="oli-hint">
          It is the only way in if you forget your passphrase, or on another device. It is shown once and is not stored anywhere.
        </p>
        <code style={{ display: 'block', wordBreak: 'break-all', margin: '8px 0' }} data-testid="recovery-code">{recoveryCode}</code>
        <label className="oli-check-row">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} data-testid="saved-check" /> I have saved this code somewhere safe
        </label>
        <button className="oli-btn oli-btn-primary" disabled={!saved} onClick={() => setRecoveryCode(null)} data-testid="recovery-done">Done</button>
      </section>
    );
  }

  // Switched off: nothing is offered. Only a way back into files that are already encrypted.
  const offered = features.vaultEncryption;
  if (!offered && summary.encrypted === 0) return null;

  const needsRecovery = !configured && summary.encrypted > 0;
  const showRecover = form === 'recover' || needsRecovery;

  return (
    <section style={{ padding: '12px 15px' }} data-testid="encryption-panel">
      {error && <div className="auth-msg error" role="alert">{error}</div>}
      {note && <div className="auth-msg" role="status" data-testid="encryption-note">{note}</div>}

      {offered && !configured && !needsRecovery && form === 'none' && (
        <div>
          <span className="oli-hint">Files on this device are not encrypted. </span>
          <button className="oli-btn oli-btn-sm" onClick={() => { reset(); setForm('setup'); }} data-testid="encryption-turn-on">Turn on encryption</button>{' '}
          <button className="oli-btn oli-btn-sm" onClick={() => { reset(); setForm('recover'); }} data-testid="have-code">I have a recovery code</button>
        </div>
      )}

      {offered && !configured && form === 'setup' && (
        <form onSubmit={(e) => { e.preventDefault(); void turnOn(); }} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <strong>Turn on vault encryption</strong>
          <p className="oli-hint">{SCOPE}</p>
          <input className="oli-input" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={`Passphrase (at least ${MIN_PASSPHRASE} characters)`} aria-label="Passphrase" data-testid="passphrase" />
          <input className="oli-input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} placeholder="Repeat the passphrase" aria-label="Repeat passphrase" data-testid="passphrase-again" />
          <label className="oli-check-row">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} data-testid="understood" /> I understand that if I lose both the passphrase and the recovery code, nobody can read these files
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="oli-btn oli-btn-primary" disabled={busy || !understood || !pass || !again} data-testid="encryption-submit">{busy ? 'Working…' : 'Turn on'}</button>
            <button type="button" className="oli-btn" onClick={() => { reset(); setForm('none'); }}>Cancel</button>
          </div>
        </form>
      )}

      {configured && !unlocked && !showRecover && (
        <form onSubmit={(e) => { e.preventDefault(); void unlock(); }} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }} data-testid="locked">
          <strong>Vault locked</strong>
          <input className="oli-input" type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Passphrase" aria-label="Passphrase" data-testid="unlock-passphrase" />
          <button type="submit" className="oli-btn oli-btn-primary" disabled={busy || !pass} data-testid="unlock">{busy ? 'Opening…' : 'Unlock'}</button>
          <button type="button" className="oli-btn oli-btn-sm" onClick={() => { reset(); setForm('recover'); }} data-testid="forgot">Forgot passphrase?</button>
        </form>
      )}

      {showRecover && !unlocked && (
        <form onSubmit={(e) => { e.preventDefault(); void recover(); }} style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="recover">
          <strong>{needsRecovery ? 'This vault has encrypted files' : 'Use your recovery code'}</strong>
          <p className="oli-hint">Enter the recovery code you saved, and choose a passphrase for this device.</p>
          <input className="oli-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Recovery code" aria-label="Recovery code" data-testid="recover-code" />
          <input className="oli-input" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="New passphrase" aria-label="New passphrase" data-testid="recover-passphrase" />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="oli-btn oli-btn-primary" disabled={busy || !code || !pass} data-testid="recover-submit">{busy ? 'Working…' : 'Open vault'}</button>
            {!needsRecovery && <button type="button" className="oli-btn" onClick={() => { reset(); setForm('none'); }}>Cancel</button>}
          </div>
        </form>
      )}

      {configured && unlocked && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }} data-testid="unlocked">
          <strong>{offered ? 'Encryption on' : 'Encrypted files unlocked'}</strong>
          <span className="oli-hint">
            {offered ? 'New private files are encrypted before they are saved or uploaded.' : 'Your older encrypted files can be opened. New files are not encrypted.'}
          </span>
          <button className="oli-btn oli-btn-sm" onClick={() => { reset(); lockVault(); }} data-testid="lock">Lock now</button>
          {offered && summary.plain > 0 && (
            <button className="oli-btn oli-btn-sm" onClick={() => void encryptExisting()} disabled={busy} data-testid="encrypt-existing">
              {busy ? 'Encrypting…' : `Encrypt ${summary.plain} older file(s)`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
