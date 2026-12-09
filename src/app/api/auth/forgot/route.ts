import { NextRequest, NextResponse } from 'next/server';
import { AuthError, clientAddress, failed, jsonBody, limit, ownOrigin, requireOwnPage, sendPasswordReset, text } from '@/lib/server/keycloak-server';

const SAME_ANSWER = 'If an account matches, an email with a link to choose a new password is on its way.';

export async function POST(req: NextRequest) {
  try {
    requireOwnPage(req);
    const body = await jsonBody(req);
    const who = text(body.identifier, 254).trim().toLowerCase();
    if (!who) throw new AuthError(400, 'Enter your username or email.');
    limit(`forgot:${clientAddress(req)}`, 5, 15 * 60_000);
    limit(`forgot-who:${who}`, 3, 15 * 60_000);
    try {
      await sendPasswordReset(who, ownOrigin(req));
    } catch (err) {
      // Not set up, or Keycloak is down: the person is told the same thing, so nothing leaks.
      console.error('password reset failed:', err instanceof Error ? err.message : err);
    }
    return NextResponse.json({ message: SAME_ANSWER }, { status: 202, headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return failed(err);
  }
}
