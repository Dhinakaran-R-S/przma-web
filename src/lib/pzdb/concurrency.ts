/**
 * concurrency.ts
 * ────────────────
 * One tiny, generic concurrency-limited mapper — shared by blob-sync.ts
 * (parallel chunk upload) and files-vault.ts (parallel multi-file sync)
 * rather than each hand-rolling its own pool. Deliberately minimal: no
 * cancellation, no per-task timeout — just "run these, at most N at once,
 * fail fast on the first rejection." Callers that need more than that
 * should reach for a real library instead of growing this one.
 */

/**
 * Runs `fn` over `items`, at most `limit` calls in flight at once, and
 * returns results in the SAME ORDER as `items` regardless of completion
 * order. Rejects as soon as any call rejects (the rest keep running to
 * completion in the background — there's no cancellation — but the
 * returned promise settles on the first failure, same as Promise.all).
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  let firstError: unknown;
  let hasError = false;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      try {
        results[index] = await fn(items[index], index);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
      }
    }
  }

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (hasError) throw firstError;
  return results;
}
