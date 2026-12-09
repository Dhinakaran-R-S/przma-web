/**
 * A holiday is one thing on one day, however many times it arrives: the backend adds a region's holidays to EVERY calendar
 * of that region, and a country and its state can both list the same day. Ordinary events are left as they are.
 */
export function oneOfEachHoliday<T extends { kind?: string | null; title: string; startsAt: string; occurrenceStart?: string | null }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((e) => {
    if (e.kind !== 'holiday') return true;
    const key = `${e.title.trim().toLowerCase()}|${(e.occurrenceStart ?? e.startsAt).slice(0, 10)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
