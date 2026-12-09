/**
 * search.ts
 * ─────────
 * The backend's search over the signed-in person's OWN saved text (its REST routes
 * /api/v1/search, /search/index, /search/stats — there is no GraphQL for it).
 *
 *   index  → saves a piece of text (it is split and embedded server-side)
 *   search → finds saved pieces by meaning ("vector"), by words ("keyword") or both
 *   stats  → how many pieces are saved
 *
 * Search only ever sees what has been indexed; nothing is indexed automatically
 * from the app, so what a person saves is always their own deliberate choice.
 */
import { BackendError } from './gql';
import { withRegistration } from './ensure-registered';

export const SEARCH_BASE = '/api/przma-proxy/api/v1';

export const SEARCH_MODES = ['hybrid', 'vector', 'keyword'] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];
export const SEARCH_SPACES = ['private', 'personal', 'public'] as const;
export type SearchSpace = (typeof SEARCH_SPACES)[number];

export interface SearchHit {
  id: string;
  source_type: string;
  source_id: string;
  title: string | null;
  chunk_index: number;
  text: string;
  score: number;
}

export interface SearchResponse {
  mode: string;
  took_ms: number;
  results: SearchHit[];
}

export interface SearchStats {
  exists: boolean;
  rows?: number;
  version?: number;
  dim?: number;
  indices?: string[];
}

export interface IndexResult {
  source_id: string;
  chunks: number;
}

async function request<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  // A brand-new account may ask before its registration has finished: register it and try once more.
  return withRegistration(token, async () => {
    const res = await fetch(`${SEARCH_BASE}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      let reason = '';
      try {
        reason = ((await res.json()) as { error?: string }).error ?? '';
      } catch {
        /* not JSON */
      }
      throw new BackendError(`search: ${reason || `HTTP ${res.status}`}`, res.status);
    }
    return (await res.json()) as T;
  });
}

export interface SearchOptions {
  mode?: SearchMode;
  limit?: number;
  space?: SearchSpace;
  sourceType?: string;
}

export async function searchPieces(q: string, token: string, opts: SearchOptions = {}): Promise<SearchResponse> {
  const query = q.trim();
  if (!query) throw new Error('type something to search for');
  const params = new URLSearchParams({ q: query, mode: opts.mode ?? 'hybrid', limit: String(Math.min(Math.max(opts.limit ?? 10, 1), 50)) });
  if (opts.space) params.set('space', opts.space);
  if (opts.sourceType) params.set('source_type', opts.sourceType);
  return request<SearchResponse>(`/search?${params}`, token);
}

export interface IndexInput {
  text: string;
  title?: string;
  sourceType?: string;
  /** Saving again with the same id replaces the earlier pieces. */
  sourceId?: string;
  space?: SearchSpace;
}

export async function indexText(input: IndexInput, token: string): Promise<IndexResult> {
  const text = input.text.trim();
  if (!text) throw new Error('there is no text to save');
  return request<IndexResult>('/search/index', token, {
    method: 'POST',
    body: JSON.stringify({
      text,
      ...(input.title?.trim() ? { title: input.title.trim() } : {}),
      source_type: input.sourceType ?? 'doc',
      ...(input.sourceId ? { source_id: input.sourceId } : {}),
      ...(input.space ? { space: input.space } : {}),
    }),
  });
}

export async function searchStats(token: string, space?: SearchSpace): Promise<SearchStats> {
  return request<SearchStats>(`/search/stats${space ? `?space=${space}` : ''}`, token);
}

/** A short piece of the matched text for a result list. */
export function snippet(text: string, max = 240): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** Scores are "higher is better"; show a percentage only when it is a 0–1 value. */
export function scoreLabel(score: number): string {
  return score >= 0 && score <= 1 ? `${Math.round(score * 100)}% match` : `score ${score.toFixed(2)}`;
}
