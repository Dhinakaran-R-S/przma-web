'use client';

/**
 * The page a share link opens (/share/{token}). Only signed-in PRZMA users inside the link's audience get past the
 * backend; everyone else is told the link cannot be opened, with the backend's reason where it gives one.
 */
import { useEffect, useState } from 'react';
import { downloadSharedFile, getSharedFile, type SharedFile } from '@/lib/backend/file-sharing';
import { saveBlobAs } from '@/lib/backend/attachments';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function size(bytes: number | null | undefined): string {
  const n = Number(bytes ?? 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export default function SharedFileView({ shareToken, token }: { shareToken: string; token: string }) {
  const [file, setFile] = useState<SharedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let current = true;
    getSharedFile(shareToken, token)
      .then((f) => current && setFile(f))
      .catch((err) => current && setError(message(err)));
    return () => {
      current = false;
    };
  }, [shareToken, token]);

  async function download() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      saveBlobAs(await downloadSharedFile(shareToken, token), file.fileName);
      setDone(true);
      // one download has been counted: show the new number of downloads left
      void getSharedFile(shareToken, token).then(setFile).catch(() => undefined);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="oli-content-inner" data-testid="shared-file">
      <div className="oli-screen-head">
        <h1>Shared file</h1>
        <p>Someone shared a file with you on PRZMA</p>
      </div>
      <div style={{ padding: '8px 15px' }}>
        {error && <p className="auth-msg error" role="alert" data-testid="shared-error">{error}</p>}
        {!file && !error && <p className="oli-hint">Opening the link…</p>}
        {file && (
          <div className="oli-member-row" style={{ alignItems: 'center' }}>
            <span className="oli-member-info">
              <span className="oli-member-name" data-testid="shared-name">{file.fileName}</span>
              <span className="oli-hint">
                {size(file.sizeBytes)} · from {file.ownerName || (file.ownerDid ?? '').replace(/^did:przma:/, '')}
                {file.expiresAt ? ` · link valid until ${new Date(file.expiresAt).toLocaleString()}` : ''}
                {file.downloadsLeft != null ? ` · ${file.downloadsLeft} download${file.downloadsLeft === 1 ? '' : 's'} left` : ''}
              </span>
            </span>
            <button className="oli-btn oli-btn-primary" onClick={() => void download()} disabled={busy || file.downloadsLeft === 0} data-testid="shared-download">
              {busy ? 'Downloading…' : 'Download'}
            </button>
          </div>
        )}
        {done && <p className="oli-hint" role="status">Downloaded.</p>}
      </div>
    </div>
  );
}
