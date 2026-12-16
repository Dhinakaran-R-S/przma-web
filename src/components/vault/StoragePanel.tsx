'use client';

/** The Storage tab: plan, space used and left, and how many files (backend: `myStorage`). */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { planName } from '@/lib/app-shell/AccessContext';
import { callOperation } from '@/lib/backend/gql';
import type { StorageSummary } from '@/lib/backend/operations.generated';

export function sizeText(bytes: number | null | undefined): string {
  let n = Math.max(0, bytes ?? 0);
  if (n < 1024) return `${Math.round(n)} B`;
  for (const unit of ['KB', 'MB', 'GB']) {
    n /= 1024;
    if (n < 1024 || unit === 'GB') return `${n.toFixed(n >= 100 ? 0 : 1)} ${unit}`;
  }
  return '';
}

export default function StoragePanel({ token, tabs }: { token: string; tabs?: ReactNode }) {
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setSummary(await callOperation('myStorage', {}, token));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [token]);
  useEffect(() => void load(), [load]);

  const percent = Math.min(100, Math.max(0, summary?.usedPercent ?? 0));
  const upgrades = (summary?.upgradePlans ?? []).filter((p): p is string => !!p);

  return (
    <div className="oli-content-inner" data-testid="storage">
      <div className="oli-screen-head">
        <h1>Vault</h1>
        <p>The space your plan gives you and what is using it</p>
      </div>
      {tabs}
      <div style={{ padding: '12px 15px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {busy && !summary && <p className="oli-hint">Loading…</p>}
        {error && (
          <div className="auth-msg error" role="alert">
            {error} <button className="oli-btn oli-btn-sm" onClick={() => void load()}>Try again</button>
          </div>
        )}
        {summary && (
          <>
            <p data-testid="storage-used">
              <strong>{sizeText(summary.usedBytes)}</strong> of {sizeText(summary.quotaBytes)} used · {sizeText(summary.freeBytes)} free · {planName(summary.plan)} plan
            </p>
            <div role="progressbar" aria-label="Storage used" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100} style={{ height: 10, borderRadius: 6, background: 'var(--oli-tab-bg)', border: '1px solid var(--oli-border)', overflow: 'hidden' }}>
              <div style={{ width: `${percent}%`, height: '100%', background: percent >= 90 ? '#e53935' : 'var(--oli-green)' }} />
            </div>
            <ul data-testid="storage-files" style={{ margin: 0, paddingLeft: 18 }}>
              <li>Private files: {summary.privateFiles ?? 0}</li>
              <li>Public files: {summary.publicFiles ?? 0}</li>
              <li>Business files: {summary.businessFiles ?? 0}</li>
            </ul>
            {upgrades.length > 0 && (
              <p>
                Need more space? <Link className="oli-btn oli-btn-sm" href="/plans">See {upgrades.map((p) => planName(p)).join(' and ')}</Link>
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
