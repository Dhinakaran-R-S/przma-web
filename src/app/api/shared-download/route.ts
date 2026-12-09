/**
 * Streams the file behind a share link to the browser.
 *
 * The backend checks, with the caller's own token, that the caller may open this link (signed-in PRZMA user inside the
 * link's audience, not expired, downloads left) and answers with a short-lived storage URL. This does the second hop on
 * the server, like /api/blob-download, and never takes a storage URL from the client: only the link's token.
 */
import { NextRequest, NextResponse } from 'next/server';
import { relayStoredFile } from '@/lib/net/relay-stored-file';
import { OPERATIONS } from '@/lib/backend/operations.generated';

const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

export async function GET(req: NextRequest) {
  const authorization = req.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const token = req.nextUrl.searchParams.get('token') ?? '';
  if (!TOKEN.test(token)) return NextResponse.json({ error: 'bad_token' }, { status: 400 });

  return relayStoredFile({
    authorization,
    document: OPERATIONS.sharedFileDownloadUrl.document,
    variables: { token },
    field: 'sharedFileDownloadUrl',
  });
}
