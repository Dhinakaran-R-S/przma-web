/** Overlaps between schedules, and free times. Works only from the calendars this person can already see. */
import { isHolidayEventId, type MergedCalendarEvent } from './merged-event';

export interface Span {
  from: number;
  to: number;
}

/** Schedules that take up time: not holidays, not all-day entries, not ticked-off tasks. */
function busy(e: MergedCalendarEvent): Span | null {
  if (isHolidayEventId(e.id) || e.all_day || e.done) return null;
  const from = Date.parse(e.start_at);
  const to = Date.parse(e.end_at);
  return Number.isFinite(from) && to > from ? { from, to } : null;
}

/** The schedules in `events` that run at the same time as start–end. */
export function overlapping(events: MergedCalendarEvent[], start: Date, end: Date, ignoreId?: string): MergedCalendarEvent[] {
  const from = start.getTime();
  const to = end.getTime();
  return events.filter((e) => {
    if (e.id === ignoreId) return false;
    const s = busy(e);
    return !!s && s.from < to && s.to > from;
  });
}

export interface FreeSlotOptions {
  minutes: number;
  days: number;
  /** Working hours, 0–24. */
  dayStart: number;
  dayEnd: number;
  weekends: boolean;
  now?: Date;
  limit?: number;
}

/** Times, on the half hour and within working hours, when nothing in `events` is running. At most three a day. */
export function freeSlots(events: MergedCalendarEvent[], o: FreeSlotOptions): Span[] {
  const now = o.now ?? new Date();
  const spans = events.map(busy).filter((s): s is Span => !!s);
  const out: Span[] = [];
  const length = o.minutes * 60_000;
  for (let i = 0; i < o.days && out.length < (o.limit ?? 12); i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    if (!o.weekends && (day.getDay() === 0 || day.getDay() === 6)) continue;
    const at = (hour: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour).getTime();
    let found = 0;
    for (let from = at(o.dayStart); from + length <= at(o.dayEnd) && found < 3; from += 30 * 60_000) {
      if (from < now.getTime()) continue;
      const to = from + length;
      if (spans.some((s) => s.from < to && s.to > from)) continue;
      out.push({ from, to });
      found++;
      from = to - 30 * 60_000; // the next suggestion starts after this one ends
    }
  }
  return out.slice(0, o.limit ?? 12);
}
