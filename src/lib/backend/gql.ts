/**
 * gql.ts
 * ───────
 * Calls any operation of the backend's GraphQL API by name. The documents and
 * the variable/result types come from operations.generated.ts, which is built
 * from the backend's own schema — so a typo or a snake_case name is a compile
 * error here instead of an "unknown field" response at runtime.
 *
 *   const circles = await callOperation('myCircles', {}, token);
 *   await callOperation('sendMessage', { toDid, content }, token);
 *
 * Goes through this app's same-origin proxy (/api/przma-proxy → the backend),
 * which is https end to end; the backend ships no CORS headers.
 */
import { SOCKET_OPERATIONS, callOverSocket, socketReady } from './socket-call';
import {
  OPERATIONS,
  type OperationName,
  type OperationResult,
  type OperationVariables,
} from './operations.generated';
import { withRegistration } from './ensure-registered';
import { learnNames } from '@/lib/app-shell/names';
import { codeFromStatus, codeOf, friendlyMessage } from './error-codes';

export const BACKEND_GRAPHQL_URL = '/api/przma-proxy/api/graphql';

export class BackendError extends Error {
  constructor(
    message: string,
    /** HTTP status, when the failure was at the HTTP layer (401 = token rejected). */
    public status?: number,
    /** GraphQL `errors[]`, when the server answered 200 with errors. */
    public errors?: { message: string; path?: string[]; extensions?: { code?: unknown } }[],
    /** The refusal code (scope_denied, rate_limited, …), when the backend named one. */
    public code?: string | null
  ) {
    super(message);
    this.name = 'BackendError';
  }
}

/** Waits before each new try after the backend says "rate_limited" (a refused call changed nothing, so it is safe to repeat). */
export const RATE_LIMIT_WAITS_MS = [1500, 4000];
const MAX_RETRY_AFTER_MS = 10_000;

export interface CallOptions {
  /** Override the endpoint (tests). */
  url?: string;
}

function isUpload(v: unknown): v is Blob {
  return typeof Blob !== 'undefined' && v instanceof Blob;
}

function buildBody(document: string, variables: Record<string, unknown>, upload: boolean): {
  body: BodyInit;
  headers: Record<string, string>;
} {
  if (!upload) {
    return { body: JSON.stringify({ query: document, variables }), headers: { 'Content-Type': 'application/json' } };
  }
  // Absinthe's upload convention: the variable holds the NAME of a form part
  // that carries the file; the browser sets the multipart boundary itself, so
  // no Content-Type header is set here.
  const form = new FormData();
  const vars: Record<string, unknown> = {};
  let n = 0;
  for (const [key, value] of Object.entries(variables)) {
    if (isUpload(value)) {
      const part = String(n++);
      vars[key] = part;
      form.append(part, value, value instanceof File ? value.name : 'upload');
    } else {
      vars[key] = value;
    }
  }
  // `query` and `variables` must come before the file parts.
  const ordered = new FormData();
  ordered.append('query', document);
  ordered.append('variables', JSON.stringify(vars));
  for (const [k, v] of form.entries()) ordered.append(k, v);
  return { body: ordered, headers: {} };
}

export async function callOperation<K extends OperationName>(
  name: K,
  variables: OperationVariables[K],
  token: string,
  opts: CallOptions = {}
): Promise<OperationResult[K]> {
  const def = OPERATIONS[name];
  if (def.kind === 'subscription') {
    throw new Error(`${name} is a subscription — use subscribeOperation (subscriptions.ts)`);
  }
  // A brand-new account may ask before its registration has finished: register it and try once more.
  return withRegistration(token, async () => {
    const { body, headers } = buildBody(def.document, variables as Record<string, unknown>, def.upload);

    const once = async (): Promise<{ result: OperationResult[K]; wait?: number }> => {
      // A message goes over the open websocket when there is one; any problem falls back to HTTP below.
      if (!def.upload && SOCKET_OPERATIONS.has(name) && socketReady()) {
        try {
          const data = await callOverSocket(def.document, variables as object);
          if (data[name] != null) return { result: data[name] as OperationResult[K] };
        } catch {
          /* use HTTP */
        }
      }
      const res = await fetch(opts.url ?? BACKEND_GRAPHQL_URL, {
        method: 'POST',
        headers: { ...headers, Authorization: `Bearer ${token}` },
        body,
      });

      if (!res.ok) {
        const answer = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
        const named = [answer?.code, answer?.error].find((v): v is string => typeof v === 'string');
        const code = (named && friendlyMessage(named) ? named : null) ?? codeFromStatus(res.status);
        const retryAfter = Number(res.headers?.get?.('retry-after'));
        throw Object.assign(new BackendError(friendlyMessage(code) ?? `${name}: HTTP ${res.status}`, res.status, undefined, code), {
          wait: retryAfter > 0 ? Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS) : undefined,
        });
      }
      const json = (await res.json()) as {
        data?: Record<string, unknown> | null;
        errors?: { message: string; path?: string[]; extensions?: { code?: unknown } }[];
      };
      if (json.errors?.length) {
        const code = codeOf(json.errors[0]);
        throw new BackendError(
          friendlyMessage(code) ?? `${name}: ${json.errors.map((e) => e.message).join('; ')}`,
          undefined,
          json.errors,
          code
        );
      }
      return { result: (json.data?.[name] ?? null) as OperationResult[K] };
    };

    for (let attempt = 0; ; attempt++) {
      try {
        const { result } = await once();
        learnNames(result);
        return result;
      } catch (err) {
        if (!(err instanceof BackendError) || err.code !== 'rate_limited' || attempt >= RATE_LIMIT_WAITS_MS.length) throw err;
        const asked = (err as { wait?: number }).wait;
        await new Promise((resolve) => setTimeout(resolve, asked ?? RATE_LIMIT_WAITS_MS[attempt]));
      }
    }
  });
}
