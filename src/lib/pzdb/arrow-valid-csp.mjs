/**
 * Replacement for apache-arrow/builder/valid.mjs (see next.config.mjs).
 *
 * The original builds its "is this value null?" test with `new Function(…)`,
 * which our Content Security Policy forbids ('unsafe-eval' is not allowed, and
 * must stay that way). It runs on every local write (tableFromArrays), so in a
 * production build nothing could be saved. This does the same with a closure.
 *
 * Covered by arrow-valid-csp.test.ts against the original.
 */
export function createIsValidFunction(nullValues) {
  if (!nullValues || nullValues.length <= 0) {
    return function isValid() {
      return true;
    };
  }
  const nanIsNull = nullValues.some((x) => x !== x);
  const nulls = new Set(nullValues.filter((x) => x === x));
  return function isValid(value) {
    if (value !== value) return !nanIsNull;
    return !nulls.has(value);
  };
}
