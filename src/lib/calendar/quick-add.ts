/**
 * "Lunch with Raj tomorrow 1pm" → the parts of a schedule. Fixed rules, no AI and no server: whatever is not
 * recognised stays in the title, and the person checks the form before anything is saved.
 */
export interface QuickAdd {
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  /** Names after "with", to be invited. */
  guests: string[];
  location: string;
  repeat: '' | 'daily' | 'weekly' | 'monthly' | 'yearly';
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH = `(?:${MONTHS.map((m) => `${m.slice(0, 3)}(?:${m.slice(3)})?`).join('|')})`;
const WEEKDAY = `(?:${DAYS.join('|')}|mon|tue|tues|wed|thu|thur|thurs|fri)`;
const CLOCK = `(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)?`;

const dayIndex = (word: string) => DAYS.findIndex((d) => d.startsWith(word.toLowerCase().slice(0, 3)));
const monthIndex = (word: string) => MONTHS.findIndex((m) => m.startsWith(word.toLowerCase().slice(0, 3)));

function hourOf(h: number, meridiem: string | undefined): number {
  if (meridiem === 'pm') return (h % 12) + 12;
  if (meridiem === 'am') return h % 12;
  // "at 3" with no am/pm means the afternoon; "at 9" the morning.
  return h >= 1 && h <= 6 ? h + 12 : h;
}

export function parseQuickAdd(text: string, now: Date = new Date()): QuickAdd | null {
  let rest = ` ${text.trim().replace(/\s+/g, ' ')} `;
  if (!rest.trim()) return null;

  /** Takes the first match out of the text. */
  const take = (re: RegExp): RegExpMatchArray | null => {
    const m = rest.match(re);
    if (m) rest = rest.replace(m[0], ' ');
    return m;
  };

  let repeat: QuickAdd['repeat'] = '';
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let dayGiven = false;
  const toWeekday = (index: number, next: boolean) => {
    let ahead = (index - day.getDay() + 7) % 7;
    if (next && ahead === 0) ahead = 7;
    day.setDate(day.getDate() + ahead);
    dayGiven = true;
  };

  const everyDay = take(new RegExp(`\\s(?:every|each) (${WEEKDAY})(?=\\s)`, 'i'));
  if (everyDay) {
    repeat = 'weekly';
    toWeekday(dayIndex(everyDay[1]), false);
  } else {
    const every = take(/\s(?:(?:every|each) (day|week|month|year)|(daily|weekly|monthly|yearly))(?=\s)/i);
    if (every) {
      const word = (every[1] ?? every[2]).toLowerCase();
      repeat = word.startsWith('da') ? 'daily' : word.startsWith('week') ? 'weekly' : word.startsWith('month') ? 'monthly' : 'yearly';
    }
  }

  let minutes: number | null = null;
  const length = take(/\sfor (\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)(?=\s)/i);
  if (length) minutes = Math.round(Number(length[1]) * (length[2].toLowerCase().startsWith('h') ? 60 : 1));

  const relative = take(/\s(day after tomorrow|tomorrow|today|tonight|next week)(?=\s)/i);
  if (relative) {
    const word = relative[1].toLowerCase();
    day.setDate(day.getDate() + (word === 'day after tomorrow' ? 2 : word === 'tomorrow' ? 1 : word === 'next week' ? 7 : 0));
    dayGiven = true;
  }

  const dated =
    take(new RegExp(`\\s(?:on )?(\\d{1,2})(?:st|nd|rd|th)? (${MONTH})(?: (\\d{4}))?(?=\\s)`, 'i')) ??
    null;
  const dated2 = dated ? null : take(new RegExp(`\\s(?:on )?(${MONTH}) (\\d{1,2})(?:st|nd|rd|th)?(?: (\\d{4}))?(?=\\s)`, 'i'));
  if (dated || dated2) {
    const d = Number(dated ? dated[1] : dated2![2]);
    const m = monthIndex(dated ? dated[2] : dated2![1]);
    const y = (dated ?? dated2)![3];
    day.setFullYear(y ? Number(y) : now.getFullYear(), m, d);
    // A date already past means next year's.
    if (!y && day < new Date(now.getFullYear(), now.getMonth(), now.getDate())) day.setFullYear(now.getFullYear() + 1);
    dayGiven = true;
  }

  if (!dayGiven) {
    const weekday = take(new RegExp(`\\s(?:(on|next|this) )?(${WEEKDAY})(?=\\s)`, 'i'));
    if (weekday) toWeekday(dayIndex(weekday[2]), weekday[1]?.toLowerCase() === 'next');
  }

  let from: [number, number] | null = null;
  let to: [number, number] | null = null;
  const range = take(new RegExp(`\\s(?:from |at )?${CLOCK}\\s*(?:-|–|to)\\s*${CLOCK}(?=\\s)`, 'i'));
  if (range && (range[3] || range[6] || range[2])) {
    const endMeridiem = range[6]?.toLowerCase();
    const startMeridiem = range[3]?.toLowerCase() ?? (endMeridiem && Number(range[1]) <= Number(range[4]) ? endMeridiem : undefined);
    from = [hourOf(Number(range[1]), startMeridiem), Number(range[2] ?? 0)];
    to = [hourOf(Number(range[4]), endMeridiem), Number(range[5] ?? 0)];
  } else {
    if (range) rest += `${range[0]} `;
    const single =
      take(new RegExp(`\\s(?:at )?(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)(?=\\s)`, 'i')) ??
      take(/\s(?:at )?(\d{1,2}):(\d{2})()(?=\s)/i) ??
      take(/\sat (\d{1,2})()()(?=\s)/i);
    if (single) from = [hourOf(Number(single[1]), single[3]?.toLowerCase() || undefined), Number(single[2] || 0)];
    else {
      const noon = take(/\s(?:at )?(noon|midnight)(?=\s)/i);
      if (noon) from = [noon[1].toLowerCase() === 'noon' ? 12 : 0, 0];
    }
  }
  if (from && (from[0] > 23 || from[1] > 59)) return null;

  // "with Raj and Priya", up to the next "at"/"in" or the end.
  const guests: string[] = [];
  const withWhom = take(/\swith ((?:@?[\w.-]+)(?:(?:\s*,\s*| and | & )@?[\w.-]+)*)(?=\s)/i);
  if (withWhom) guests.push(...withWhom[1].split(/\s*,\s*| and | & /i).map((n) => n.replace(/^@/, '').trim()).filter(Boolean));

  let location = '';
  const place = take(/\s(?:at|in) ([^,]+?)(?=\s*$)/i);
  if (place) location = place[1].trim();

  const allDay = !from;
  const start = new Date(day);
  if (from) start.setHours(from[0], from[1], 0, 0);
  // A time that has already passed today means tomorrow, unless the day was named.
  if (from && !dayGiven && start <= now) start.setDate(start.getDate() + 1);
  let end = new Date(start);
  if (to) {
    end.setHours(to[0], to[1], 0, 0);
    if (end <= start) end.setDate(end.getDate() + 1);
  } else if (allDay) end.setHours(23, 59, 0, 0);
  else end = new Date(start.getTime() + (minutes ?? 60) * 60_000);

  let title = rest.replace(/\s+/g, ' ').trim().replace(/^[,\s-]+|[,\s-]+$/g, '').replace(/\s(?:on|at|in)$/i, '');
  if (withWhom) title = `${title || 'Meeting'} with ${guests.join(', ')}`;
  title = (title || 'New schedule').replace(/^./, (c) => c.toUpperCase());

  return { title, start, end, allDay, guests, location, repeat };
}
