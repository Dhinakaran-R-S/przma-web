import { NextRequest } from 'next/server';
import { REFRESH_COOKIE, endSession, failed, requireOwnPage, signedOut } from '@/lib/server/keycloak-server';

export async function POST(req: NextRequest) {
  try {
    requireOwnPage(req);
    const refresh = req.cookies.get(REFRESH_COOKIE)?.value;
    // The cookie is removed even when Keycloak cannot be reached.
    if (refresh) await endSession(refresh).catch((err) => console.error('logout at Keycloak failed:', err.message));
    return signedOut();
  } catch (err) {
    return failed(err);
  }
}
