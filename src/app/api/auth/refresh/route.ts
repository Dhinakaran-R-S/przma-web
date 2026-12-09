import { NextRequest } from 'next/server';
import { AuthError, REFRESH_COOKIE, failed, refreshGrant, requireOwnPage, signedIn, signedOut } from '@/lib/server/keycloak-server';

export async function POST(req: NextRequest) {
  try {
    requireOwnPage(req);
    const refresh = req.cookies.get(REFRESH_COOKIE)?.value;
    if (!refresh) return signedOut(401);
    return signedIn(await refreshGrant(refresh));
  } catch (err) {
    // Refused by Keycloak: the session is over. Anything else may be temporary, so the cookie is kept.
    if (err instanceof AuthError && (err.status === 401 || err.status === 403) && err.message !== 'Request refused.') {
      return signedOut(401);
    }
    return failed(err);
  }
}
