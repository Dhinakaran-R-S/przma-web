/**
 * removed-files.ts
 * ────────────────
 * Which server copies this browser must NOT bring back.
 *
 * The backend has no way to delete a stored file. Without this list, a file the
 * person deleted (or replaced with an encrypted copy) would be downloaded again
 * by the next restore. The list holds only the server's content hashes, and only
 * for this browser: another device still sees the server copy.
 */

const keyFor = (vault: string) => `przma.removed.${vault}`;

function read(vault: string): Set<string> {
  try {
    const raw = localStorage.getItem(keyFor(vault));
    return new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function write(vault: string, set: Set<string>): void {
  try {
    localStorage.setItem(keyFor(vault), JSON.stringify([...set]));
  } catch (err) {
    console.warn('removed-files: could not save the list; a deleted file may come back', err);
  }
}

const entry = (space: string, serverCas: string) => `${space}:${serverCas}`;

export function markRemoved(vault: string, space: string, serverCas: string): void {
  const set = read(vault);
  set.add(entry(space, serverCas));
  write(vault, set);
}

/** The same content was uploaded again on purpose: it may be restored again. */
export function unmarkRemoved(vault: string, space: string, serverCas: string): void {
  const set = read(vault);
  if (set.delete(entry(space, serverCas))) write(vault, set);
}

export function isRemoved(vault: string, space: string, serverCas: string): boolean {
  return read(vault).has(entry(space, serverCas));
}
