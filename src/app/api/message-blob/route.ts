/**
 * Streams the file attached to a chat message to the browser.
 *
 * The backend decides who may read it: `messageBlobUrl` only answers for a message
 * the caller sent or received, using the caller's own token (forwarded as-is). This
 * route only checks the shape of its two inputs and relays the bytes.
 */
import { NextRequest, NextResponse } from 'next/server';
import { relayStoredFile } from '@/lib/net/relay-stored-file';
import { OPERATIONS } from '@/lib/backend/operations.generated';

// A thread key is a DID, `c_<circle id>` or `sys`; a message id is a time-sortable id.
const THREAD_KEY = /^[A-Za-z0-9:._-]{1,300}$/;
const MESSAGE_ID = /^[A-Za-z0-9._-]{1,120}$/;

export async function GET(req: NextRequest) {
  const authorization = req.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const threadKey = req.nextUrl.searchParams.get('threadKey') ?? '';
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!THREAD_KEY.test(threadKey)) return NextResponse.json({ error: 'bad_thread' }, { status: 400 });
  if (!MESSAGE_ID.test(id)) return NextResponse.json({ error: 'bad_message' }, { status: 400 });

  return relayStoredFile({
    authorization,
    document: OPERATIONS.messageBlobUrl.document,
    variables: { threadKey, id },
    field: 'messageBlobUrl',
  });
}
