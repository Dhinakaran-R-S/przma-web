/**
 * attachments.ts
 * ──────────────
 * Getting the file attached to a chat message onto the person's device.
 *
 * The bytes come through this app's own /api/message-blob route (which asks the
 * backend for a short-lived storage link with the caller's own token), so the
 * storage host never has to be reachable or trusted from the browser.
 */
export const MESSAGE_BLOB_ROUTE = '/api/message-blob';

export async function fetchAttachment(threadKey: string, id: string, token: string): Promise<Blob> {
  const qs = new URLSearchParams({ threadKey, id });
  const res = await fetch(`${MESSAGE_BLOB_ROUTE}?${qs}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) throw new Error('your sign-in has expired — sign in again to open this file');
  if (res.status === 404) throw new Error('this message has no file, or you are not allowed to open it');
  if (!res.ok) throw new Error(`could not fetch the file (HTTP ${res.status})`);
  return res.blob();
}

/** A file name that is safe to hand to the browser: no folders, no control characters. */
export function safeFileName(name: string | null | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim().replace(/^\.+/, '');
  return cleaned.slice(0, 200) || 'file';
}

/** Offers a Blob to the person as a download. */
export function saveBlobAs(blob: Blob, filename: string | null | undefined): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(filename);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // give the browser a moment to start the download before the link is released
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Fetch and save in one step. */
export async function downloadAttachment(threadKey: string, id: string, filename: string | null | undefined, token: string): Promise<void> {
  saveBlobAs(await fetchAttachment(threadKey, id, token), filename);
}
