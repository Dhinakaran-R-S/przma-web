import { NextRequest } from 'next/server';
import { AuthError, clientAddress, failed, jsonBody, limit, passwordGrant, requireOwnPage, signedIn, text } from '@/lib/server/keycloak-server';

export async function POST(req: NextRequest) {
  try {
    requireOwnPage(req);
    const body = await jsonBody(req);
    const username = text(body.username, 254).trim();
    const password = text(body.password, 256);
    if (!username || !password) throw new AuthError(400, 'Enter your username and password.');
    limit(`login:${clientAddress(req)}:${username.toLowerCase()}`, 8, 5 * 60_000);
    limit(`login-all:${clientAddress(req)}`, 40, 5 * 60_000);
    return signedIn(await passwordGrant(username, password));
  } catch (err) {
    return failed(err);
  }
}
