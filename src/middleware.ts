/**
 * Developer-only pages and test APIs are not part of the product, so a production
 * build answers 404 for them. They include a mock database that anyone could write
 * to without signing in, and a password-relay route nothing uses any more.
 *
 * To use them on a private test server, build with ENABLE_DEV_PAGES=1.
 */
import { NextResponse, type NextRequest } from 'next/server';

const DEV_ONLY = [
  /^\/pzdb-test(\/|$)/,
  /^\/system-check(\/|$)/,
  /^\/canvas-crdt-demo(\/|$)/,
  /^\/api\/mock-[a-z]+(\/|$)/,
  /^\/api\/keycloak-ropc(\/|$)/,
];

export const isDevOnlyPath = (pathname: string): boolean => DEV_ONLY.some((r) => r.test(pathname));

export function middleware(req: NextRequest) {
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEV_PAGES !== '1' && isDevOnlyPath(req.nextUrl.pathname)) {
    return new NextResponse('Not found', { status: 404 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    '/pzdb-test/:path*',
    '/system-check/:path*',
    '/canvas-crdt-demo/:path*',
    '/api/mock-graphql/:path*',
    '/api/mock-blob/:path*',
    '/api/mock-pzdb/:path*',
    '/api/keycloak-ropc/:path*',
  ],
};
