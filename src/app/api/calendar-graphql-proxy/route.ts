/**
 * Same-origin proxy for the real GraphQL/LanceDB calendar backend
 * (backend team's own repo, deployed at 172.235.18.126:4201 — not
 * ours to modify). That backend ships no CORS headers, so a browser
 * calling it directly from a different origin (this app's own
 * localhost:3000, or wherever it's deployed) gets silently blocked on
 * the preflight. CORS is a BROWSER-enforced rule — a server-to-server
 * request made from here (Next.js's Node runtime, not the browser)
 * is not subject to it at all, so proxying through this route sidesteps
 * the problem entirely without the backend team changing anything.
 *
 * The browser only ever talks to /api/calendar-graphql-proxy (same
 * origin as the page, no CORS needed). This route forwards the body
 * and Authorization header on to the real backend and relays its
 * response back verbatim.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSecureTarget } from "@/lib/net/secure-url";

// Server-only (no NEXT_PUBLIC_ prefix) — this URL is never shipped to
// the browser bundle, since the browser never calls it directly.
//
// No built-in default on purpose: the old default was the backend's public
// plain-HTTP port (172.235.18.126:4201), which would silently send bearer
// tokens across the internet unencrypted if the variable was ever missing.
// It must be https://, or http:// to localhost (e.g. the same container).
export async function POST(req: NextRequest) {
  let CALENDAR_BACKEND_URL: string;
  try {
    CALENDAR_BACKEND_URL = requireSecureTarget(process.env.CALENDAR_GRAPHQL_BACKEND_URL, "CALENDAR_GRAPHQL_BACKEND_URL");
  } catch (err) {
    return NextResponse.json({ error: "proxy_misconfigured", message: (err as Error).message }, { status: 500 });
  }

  const body = await req.text();
  const authorization = req.headers.get("authorization");

  const upstream = await fetch(`${CALENDAR_BACKEND_URL}/api/graphql`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body,
  });

  const text = await upstream.text();
  return new NextResponse(text, {
    status: upstream.status,
    headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
  });
}
