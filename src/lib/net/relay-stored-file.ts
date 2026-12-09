/**
 * Server-side helper for the routes that hand a stored file to the browser.
 *
 * The backend answers with a short-lived presigned storage URL. Fetching that URL
 * straight from the browser would need the storage bucket to allow our origin
 * (CORS) and our security policy to allow its host. This does the second hop on
 * the server instead: it asks the backend for the URL with the CALLER'S OWN token,
 * fetches it, and relays the bytes.
 *
 * The storage URL is never taken from the client, only what the backend returns,
 * and it must still be https (or localhost) before it is used, so this cannot be
 * turned into a fetch-anything proxy.
 */
import { NextResponse } from 'next/server';
import { isSecureTarget, requireSecureTarget } from '@/lib/net/secure-url';

export type StoredFileField = 'blobDownloadUrl' | 'messageBlobUrl' | 'sharedFileDownloadUrl';

export async function relayStoredFile(opts: {
  /** The caller's `Authorization: Bearer …` header, forwarded as-is. */
  authorization: string;
  /** The GraphQL document that returns `{ url }` under `field`. */
  document: string;
  variables: Record<string, unknown>;
  field: StoredFileField;
}): Promise<NextResponse> {
  let backend: string;
  try {
    backend = requireSecureTarget(process.env.CALENDAR_GRAPHQL_BACKEND_URL, 'CALENDAR_GRAPHQL_BACKEND_URL');
  } catch (err) {
    return NextResponse.json({ error: 'proxy_misconfigured', message: (err as Error).message }, { status: 500 });
  }

  const ask = await fetch(`${backend}/api/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: opts.authorization },
    body: JSON.stringify({ query: opts.document, variables: opts.variables }),
  });
  if (!ask.ok) return NextResponse.json({ error: 'backend_error' }, { status: ask.status === 401 ? 401 : 502 });

  const answer = (await ask.json()) as {
    data?: Record<string, { url?: string } | null>;
    errors?: { message: string }[];
  };
  const url = answer.data?.[opts.field]?.url;
  if (!url) {
    return NextResponse.json({ error: 'not_found', message: answer.errors?.[0]?.message }, { status: 404 });
  }
  if (!isSecureTarget(url)) return NextResponse.json({ error: 'insecure_storage_url' }, { status: 502 });

  const blob = await fetch(url);
  if (!blob.ok || !blob.body) return NextResponse.json({ error: 'storage_error' }, { status: 502 });

  return new NextResponse(blob.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'private, no-store',
      ...(blob.headers.get('content-length') ? { 'Content-Length': blob.headers.get('content-length')! } : {}),
    },
  });
}
