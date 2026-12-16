/** A calendar file (iCalendar) of schedules, to open in Google, Outlook or Apple calendars. */
import { isHolidayEventId, type MergedCalendarEvent } from './merged-event';
import { allDayDate } from './schedule-x-dates';

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const utc = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dateOnly = (iso: string) => allDayDate(iso).toString().replace(/-/g, '');

/** An all-day entry's end is the day AFTER its last day in this format. */
function dayAfter(iso: string): string {
  return allDayDate(iso).add({ days: 1 }).toString().replace(/-/g, '');
}

/** Lines longer than 75 bytes are continued on the next line with a space. */
function fold(line: string): string {
  const out: string[] = [];
  let part = '';
  let size = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (size + n > 73) {
      out.push(part);
      part = '';
      size = 0;
    }
    part += ch;
    size += n;
  }
  out.push(part);
  return out.join('\r\n ');
}

export function toIcs(events: MergedCalendarEvent[], now: Date = new Date()): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PRZMA//Calendar//EN', 'CALSCALE:GREGORIAN'];
  const seen = new Set<string>();
  for (const e of events) {
    // A repeating schedule is written once, as its series with a repeat rule.
    if (isHolidayEventId(e.id) || seen.has(e.id)) continue;
    seen.add(e.id);
    const start = (e.is_recurring && e.series_start) || e.start_at;
    const end = (e.is_recurring && e.series_end) || e.end_at;
    lines.push('BEGIN:VEVENT', `UID:${e.id}@przma`, `DTSTAMP:${utc(now.toISOString())}`);
    if (e.all_day) lines.push(`DTSTART;VALUE=DATE:${dateOnly(start)}`, `DTEND;VALUE=DATE:${dayAfter(end)}`);
    else lines.push(`DTSTART:${utc(start)}`, `DTEND:${utc(end)}`);
    lines.push(`SUMMARY:${esc(e.title)}`);
    if (e.location) lines.push(`LOCATION:${esc(e.location)}`);
    const details = [e.description, e.notes].filter(Boolean).join('\n');
    if (details) lines.push(`DESCRIPTION:${esc(details)}`);
    const r = e.recurrence;
    if (e.is_recurring && r) {
      const rule = [`FREQ=${r.freq.toUpperCase()}`];
      if (r.interval && r.interval > 1) rule.push(`INTERVAL=${r.interval}`);
      if (r.byDay?.length) rule.push(`BYDAY=${r.byDay.join(',')}`);
      if (r.count) rule.push(`COUNT=${r.count}`);
      else if (r.until) rule.push(`UNTIL=${utc(r.until)}`);
      lines.push(`RRULE:${rule.join(';')}`);
      for (const x of r.exdates ?? []) if (!e.all_day && !Number.isNaN(Date.parse(x))) lines.push(`EXDATE:${utc(x)}`);
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function downloadIcs(events: MergedCalendarEvent[], fileName: string): void {
  const url = URL.createObjectURL(new Blob([toIcs(events)], { type: 'text/calendar;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileName.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'calendar'}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
