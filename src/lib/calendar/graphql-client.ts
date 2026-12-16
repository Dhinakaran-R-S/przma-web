// Generic GraphQL client for the pulled LanceDB/S3-backed calendar
// backend (D:\przma_code\przma_backend, from nagalakshmisank's
// przma_calendar branch) — a genuinely different backend from
// calendar-client.ts/individual-calendar-client.ts, which talk REST to
// our OWN backend. This one has no REST calendar surface at all —
// every operation goes through /api/graphql.
//
// No mock-auth bypass exists on that backend (confirmed directly —
// grepped for it, found nothing). Every call needs a real Keycloak JWT.
// Since both backends point at the SAME Keycloak realm/client
// (przma / przma-app), the same session.token this app already gets
// from a real (non-mock) login should work here too — untested until
// we have a request to verify against.
//
// Goes through /api/calendar-graphql-proxy (this app's own Next.js
// server), not straight to the backend — that backend ships no CORS
// headers and is the backend team's own codebase, not ours to patch.
// A same-origin browser call plus a server-side proxy hop sidesteps
// CORS entirely without touching their code. See that route for the
// real backend URL (server-only env var, not exposed to the browser).
import { withRegistration } from '@/lib/backend/ensure-registered';
import { learnNames } from '@/lib/app-shell/names';
import { friendlyMessage } from '@/lib/backend/error-codes';

const GRAPHQL_BACKEND = process.env.NEXT_PUBLIC_GRAPHQL_CALENDAR_BACKEND || '/api/calendar-graphql-proxy';
const GRAPHQL_ENDPOINT = GRAPHQL_BACKEND.startsWith('/') ? GRAPHQL_BACKEND : `${GRAPHQL_BACKEND}/api/graphql`;

export class GraphQLError extends Error {
  constructor(public errors: { message: string; path?: string[] }[]) {
    super(errors.map((e) => friendlyMessage(e.message) ?? e.message).join('; '));
  }
}

export async function graphqlRequest<T>(
  query: string,
  variables: Record<string, unknown>,
  token: string
): Promise<T> {
  // A brand-new account may ask before its registration has finished: register it and try once more.
  return withRegistration(token, async () => {
    const res = await fetch(GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!res.ok) {
      throw new Error(`graphqlRequest: HTTP ${res.status}`);
    }

    const body = await res.json();

    if (body.errors) {
      throw new GraphQLError(body.errors);
    }

    learnNames(body.data);
    return body.data as T;
  });
}
