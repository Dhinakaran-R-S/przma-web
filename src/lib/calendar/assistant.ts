/**
 * The calendar helper: one box that understands short commands about the schedules already on screen.
 * Fixed rules, no AI and no server, so nothing typed here leaves the device. It never changes anything by itself:
 * it answers, or hands the person a filled-in form or the matching schedule to confirm.
 *
 * It sits behind one function, `ask`, so a smarter backend can later be tried first and these rules kept as the
 * fallback without touching the screen.
 */
import { freeSlots, type Span } from './conflicts';
import { isHolidayEventId, type MergedCalendarEvent } from './merged-event';
import { parseQuickAdd, type QuickAdd } from './quick-add';

export type Answer =
  | { kind: 'draft'; draft: QuickAdd }
  | { kind: 'list'; title: string; events: MergedCalendarEvent[]; empty: string }
  | { kind: 'free'; title: string; slots: Span[]; minutes: number; empty: string }
  | { kind: 'open'; title: string; events: MergedCalendarEvent[]; empty: string }
  | { kind: 'help'; message: string };

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTH_RE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i;

export const HELP =
  'Try: “what’s on tomorrow”, “am I free friday afternoon”, “next meeting”, “find a 1 hour slot next week”, “move dentist”, “find lunch”, or type a schedule like “Lunch with raj tomorrow 1pm”.';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

interface Range {
  from: Date;
  to: Date;
  label: string;
  /** Part of the day, if the person named one. */
  part?: { start: number; end: number };
}

/** "today", "tomorrow", "friday", "this week", "next week", "this weekend", "12 dec" → the days meant. */
export function rangeOf(text: string, now: Date): Range | null {
  const t = ` ${text.toLowerCase()} `;
  const today = startOfDay(now);
  let part: Range['part'];
  if (/\bmorning\b/.test(t)) part = { start: 8, end: 12 };
  else if (/\bafternoon\b/.test(t)) part = { start: 12, end: 17 };
  else if (/\bevening\b/.test(t)) part = { start: 17, end: 21 };

  const one = (d: Date, label: string): Range => ({ from: d, to: addDays(d, 1), label, part });
  if (/\bday after tomorrow\b/.test(t)) return one(addDays(today, 2), 'the day after tomorrow');
  if (/\btomorrow\b/.test(t)) return one(addDays(today, 1), 'tomorrow');
  if (/\btoday\b|\btonight\b/.test(t)) return one(today, 'today');
  if (/\byesterday\b/.test(t)) return one(addDays(today, -1), 'yesterday');
  if (/\bthis weekend\b|\bweekend\b/.test(t)) {
    const sat = addDays(today, (6 - today.getDay() + 7) % 7);
    return { from: sat, to: addDays(sat, 2), label: 'this weekend', part };
  }
  if (/\bnext week\b/.test(t)) {
    const mon = addDays(today, ((8 - today.getDay()) % 7) || 7);
    return { from: mon, to: addDays(mon, 7), label: 'next week', part };
  }
  if (/\bthis week\b|\bthe week\b|\bweek\b/.test(t)) return { from: today, to: addDays(today, 7 - ((today.getDay() + 6) % 7)), label: 'this week', part };
  if (/\bnext month\b/.test(t)) return { from: new Date(today.getFullYear(), today.getMonth() + 1, 1), to: new Date(today.getFullYear(), today.getMonth() + 2, 1), label: 'next month', part };
  if (/\bthis month\b/.test(t)) return { from: today, to: new Date(today.getFullYear(), today.getMonth() + 1, 1), label: 'this month', part };
  const wd = DAYS.findIndex((d) => new RegExp(`\\b(?:${d}|${d.slice(0, 3)}${d === 'tuesday' || d === 'thursday' ? '|' + d.slice(0, 4) : ''})\\b`).test(t));
  if (wd >= 0) {
    const next = /\bnext\b/.test(t);
    let ahead = (wd - today.getDay() + 7) % 7;
    if (next && ahead === 0) ahead = 7;
    return one(addDays(today, ahead), DAYS[wd][0].toUpperCase() + DAYS[wd].slice(1));
  }
  if (MONTH_RE.test(t) && /\d/.test(t)) {
    const d = parseQuickAdd(text, now);
    if (d) return one(startOfDay(d.start), d.start.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }));
  }
  return null;
}

/** "for 30 min", "1 hour", "2h", "90 minutes" → minutes. */
function minutesOf(text: string): number | null {
  const m = text.toLowerCase().match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return Math.round(/^h/.test(m[2]) ? n * 60 : n);
}

const STOP = new Set(['the', 'a', 'an', 'my', 'me', 'to', 'for', 'of', 'on', 'at', 'in', 'is', 'it', 'and', 'with', 'all', 'please', 'meeting', 'event', 'schedule', 'appointment']);
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));

/** The schedules whose title, place or notes share words with `query`, best match first. Upcoming ones win ties. */
export function matching(events: MergedCalendarEvent[], query: string, now: Date): MergedCalendarEvent[] {
  const terms = words(query);
  if (terms.length === 0) return [];
  return events
    .filter((e) => !isHolidayEventId(e.id))
    .map((e) => {
      const hay = words([e.title, e.location, e.description, e.notes].join(' '));
      const hits = terms.filter((t) => hay.some((h) => h.startsWith(t) || t.startsWith(h))).length;
      const upcoming = Date.parse(e.end_at) >= now.getTime();
      return { e, score: hits * 10 + (upcoming ? 3 : 0) - (upcoming ? Math.min(Date.parse(e.start_at) - now.getTime(), 9e11) / 9e11 : 0) };
    })
    .filter((x) => x.score >= 10)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.e);
}

const inRange = (e: MergedCalendarEvent, r: Range) => {
  const s = Date.parse(e.start_at);
  const f = Date.parse(e.end_at);
  if (!(f > r.from.getTime() && s < r.to.getTime())) return false;
  if (!r.part || e.all_day) return true;
  const dayOf = startOfDay(new Date(s)).getTime();
  return s < dayOf + r.part.end * 3600_000 && f > dayOf + r.part.start * 3600_000;
};

export function ask(input: string, events: MergedCalendarEvent[], now: Date = new Date()): Answer {
  const text = input.trim().replace(/\s+/g, ' ');
  if (!text) return { kind: 'help', message: HELP };
  const lower = text.toLowerCase();
  const real = events.filter((e) => !isHolidayEventId(e.id));
  const range = rangeOf(text, now);

  // "move dentist", "cancel lunch", "reschedule the review": find it and open it, where it can be edited or deleted.
  const change = lower.match(/^(?:please )?(move|reschedule|postpone|cancel|delete|remove|edit|change|rename|update)\s+(.+)$/);
  if (change) {
    const found = matching(real, change[2].replace(/\b(?:to|for|on|at)\b.*$/, ''), now);
    const verb = change[1];
    const what = /^(cancel|delete|remove)$/.test(verb) ? 'delete it' : 'change it';
    return { kind: 'open', title: found.length ? `Open one to ${what}` : '', events: found.slice(0, 5), empty: `No schedule matches “${change[2]}”.` };
  }

  // "find lunch", "search dentist", "where is the review"
  const search = lower.match(/^(?:find|search|look for|show me|where is|when is|when's)\s+(?:my |the |a )?(.+)$/);
  if (search && !/\b(free|slot|time|available)\b/.test(search[1]) && !(rangeOf(search[1], now) && words(search[1].replace(/today|tomorrow|week|weekend|month|morning|afternoon|evening|\bnext\b|\bthis\b/g, '')).length === 0)) {
    const found = matching(real, search[1], now);
    return { kind: 'open', title: `Matches for “${search[1]}”`, events: found.slice(0, 8), empty: `Nothing matches “${search[1]}”.` };
  }

  // "next meeting", "what's next"
  if (/^(?:what'?s|what is|when'?s|when is|show)?\s*(?:my )?(?:next|upcoming)(?: (?:meeting|event|schedule|appointment|one|thing))?\??$/.test(lower) || /\bwhat'?s next\b/.test(lower)) {
    const next = real.filter((e) => !e.done && Date.parse(e.end_at) >= now.getTime()).sort((a, b) => a.start_at.localeCompare(b.start_at))[0];
    return { kind: 'list', title: 'Your next schedule', events: next ? [next] : [], empty: 'Nothing coming up.' };
  }

  // "am I free tomorrow afternoon", "find a 1 hour slot next week", "when am i free friday"
  if (/\b(free|available|availability|open slot|slot|find a time|find time|gap)\b/.test(lower) && /^(?:am i|are we|when|find|any|is there|do i|what|show|suggest|give)|\b(?:find a time|slot|free time)\b/.test(lower)) {
    const minutes = minutesOf(text) ?? 60;
    const r = range ?? { from: startOfDay(now), to: addDays(startOfDay(now), 7), label: 'the next 7 days' };
    const days = Math.max(1, Math.round((r.to.getTime() - startOfDay(now).getTime()) / 86400000));
    const wanted = freeSlots(real, { minutes, days: Math.min(days, 30), dayStart: r.part?.start ?? 9, dayEnd: r.part?.end ?? 18, weekends: true, now, limit: 60 })
      .filter((s) => s.from >= r.from.getTime() && s.from < r.to.getTime())
      .slice(0, 6);
    const hours = minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}` : `${minutes} minutes`;
    return { kind: 'free', title: `Free for ${hours}, ${r.label}${r.part ? ` ${/\bmorning\b/.test(lower) ? 'morning' : /\bafternoon\b/.test(lower) ? 'afternoon' : 'evening'}` : ''}`, slots: wanted, minutes, empty: `You have no free ${hours} slot ${r.label}.` };
  }

  // "what's on tomorrow", "show my week", "agenda friday", "do I have anything today"
  if (range && /^(?:what|what'?s|whats|show|list|any|anything|do i have|have i|agenda|schedule|my|am i busy|is there|how)/.test(lower) && !parseHasTime(text)) {
    const list = real.filter((e) => inRange(e, range)).sort((a, b) => a.start_at.localeCompare(b.start_at));
    return { kind: 'list', title: `On ${range.label}${range.part ? ` (${/\bmorning\b/.test(lower) ? 'morning' : /\bafternoon\b/.test(lower) ? 'afternoon' : 'evening'})` : ''}`, events: list, empty: `Nothing is scheduled ${range.label === 'today' || range.label === 'tomorrow' ? range.label : `on ${range.label}`}.` };
  }

  // Anything else is a new schedule.
  const draft = parseQuickAdd(text, now);
  return draft ? { kind: 'draft', draft } : { kind: 'help', message: HELP };
}

/** A clock time in the text ("1pm", "at 3:30") means a new schedule, not a question. */
function parseHasTime(text: string): boolean {
  return /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\bat \d{1,2}(?::\d{2})?\b/i.test(text);
}
