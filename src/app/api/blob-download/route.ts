/**
 * Streams a vault file from the backend's object storage to the browser.
 *
 * The backend hands out short-lived presigned S3 URLs (GraphQL
 * `blobDownloadUrl`). The shared helper does the second hop on the server
 * (no bucket CORS rules, no storage host in our security policy) and never takes
 * a storage URL from the client — only a hash — so this cannot be turned into a
 * fetch-anything proxy.
 */
import { NextRequest, NextResponse } from 'next/server';
import { relayStoredFile } from '@/lib/net/relay-stored-file';
import { OPERATIONS } from '@/lib/backend/operations.generated';

const HASH = /^[a-f0-9]{64}$/; // SHA-256, lower-case hex — the backend's blob name
const SPACES = new Set(['private', 'public']);
const DID = /^did:[A-Za-z0-9:._-]{1,200}$/;

export async function GET(req: NextRequest) {
  const authorization = req.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const hash = req.nextUrl.searchParams.get('hash') ?? '';
  const space = req.nextUrl.searchParams.get('space') ?? 'private';
  const ownerDid = req.nextUrl.searchParams.get('ownerDid');
  if (!HASH.test(hash)) return NextResponse.json({ error: 'bad_hash' }, { status: 400 });
  if (!SPACES.has(space)) return NextResponse.json({ error: 'bad_space' }, { status: 400 });
  if (ownerDid && !DID.test(ownerDid)) return NextResponse.json({ error: 'bad_owner' }, { status: 400 });

  return relayStoredFile({
    authorization,
    document: OPERATIONS.blobDownloadUrl.document,
    variables: { hash, space, ...(ownerDid ? { ownerDid } : {}) },
    field: 'blobDownloadUrl',
  });
}
