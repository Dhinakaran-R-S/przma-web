// World calendar systems shown alongside the Gregorian grid.
// Only systems Intl.DateTimeFormat supports natively are listed here —
// Julian, Bahá'í, Mayan, and regional Hindu/Korean-lunar variants need a
// dedicated conversion library and are deliberately out of scope for this
// picker (see the calendar systems reference doc).
export const CALENDAR_SYSTEMS = [
  { id: 'gregory', label: 'Gregorian' },
  { id: 'islamic-umalqura', label: 'Islamic / Hijri' },
  { id: 'hebrew', label: 'Hebrew' },
  { id: 'chinese', label: 'Chinese' },
  { id: 'buddhist', label: 'Buddhist' },
  { id: 'persian', label: 'Persian / Solar Hijri' },
  { id: 'ethiopic', label: 'Ethiopian' },
  { id: 'coptic', label: 'Coptic' },
  { id: 'japanese', label: 'Japanese' },
  { id: 'roc', label: 'Taiwan (ROC)' },
  { id: 'indian', label: 'Indian National (Saka)' },
] as const;

export type CalendarSystemId = (typeof CALENDAR_SYSTEMS)[number]['id'];

export function formatInCalendarSystem(date: Date, calendar: CalendarSystemId): string {
  try {
    return new Intl.DateTimeFormat('en', {
      calendar,
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(date);
  } catch {
    // Some engines lack a given calendar; fall back to Gregorian rather
    // than showing a blank/broken label.
    return new Intl.DateTimeFormat('en', { year: 'numeric', month: 'long', day: 'numeric' }).format(date);
  }
}
