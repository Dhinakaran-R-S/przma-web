'use client';

/**
 * People are shown by their NAME, never by their identifier. The backend's lists mostly carry only identifiers, so names are
 * looked up once (lookupUser) and remembered for the session. Until a name is known, or when someone has none, their
 * username is shown: never the "did:przma:" form.
 */
import { useCallback, useEffect, useState } from 'react';
import { lookupUser } from '@/lib/backend/people';

const known = new Map<string, string>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
/** The backend limits how fast people can be looked up. */
const AT_ONCE = 20;

export const handleOf = (did: string | null | undefined): string => (did ?? '').replace(/^did:przma:/, '') || 'Someone';

export function nameFor(did: string | null | undefined): string {
  return (did && known.get(did)) || handleOf(did);
}

export function rememberName(did: string | null | undefined, name: string | null | undefined): void {
  if (!did || !name || name === did || known.get(did) === name) return;
  known.set(did, name);
  listeners.forEach((l) => l());
}

/** Where the backend puts a name, and the identifier it belongs to (same object). */
const NAMED: [name: string, did: string][] = [
  ['followerName', 'followerDid'],
  ['targetName', 'targetDid'],
  ['ownerName', 'ownerDid'],
  ['memberName', 'memberDid'],
  ['inviteeName', 'inviteeDid'],
  ['actorName', 'actorDid'],
  ['peerName', 'peerDid'],
  ['reactorName', 'did'],
  ['fromName', 'fromDid'],
  ['userName', 'did'],
  ['cardName', 'cardDid'],
];

/** Remembers every name that arrives with a backend answer, so no screen has to ask for it again (or show an identifier). */
export function learnNames(data: unknown, depth = 0): void {
  if (!data || typeof data !== 'object' || depth > 5) return;
  if (Array.isArray(data)) {
    for (const item of data) learnNames(item, depth + 1);
    return;
  }
  const row = data as Record<string, unknown>;
  for (const [nameKey, didKey] of NAMED) {
    const name = row[nameKey];
    const did = row[didKey];
    if (typeof name === 'string' && typeof did === 'string') rememberName(did, name);
  }
  for (const value of Object.values(row)) if (value && typeof value === 'object') learnNames(value, depth + 1);
}

/** For a screen: looks up the people on it and returns "what to call this person". */
export function useNames(dids: (string | null | undefined)[], token: string | null | undefined): (did: string | null | undefined) => string {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    listeners.add(again);
    return () => void listeners.delete(again);
  }, []);
  const key = [...new Set(dids.filter((d): d is string => !!d && d.startsWith('did:przma:')))].sort().join(' ');
  useEffect(() => {
    if (!token || !key) return;
    for (const did of key.split(' ').filter((d) => !known.has(d) && !asked.has(d)).slice(0, AT_ONCE)) {
      asked.add(did);
      Promise.resolve(lookupUser(handleOf(did), token))
        .then((a) => rememberName(did, a?.displayName || a?.nickname))
        .catch(() => asked.delete(did)); // try again another time
    }
  }, [key, token]);
  // A new function each time names arrive, so lists that depend on it are rebuilt.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useCallback((did) => nameFor(did), [tick]);
}
