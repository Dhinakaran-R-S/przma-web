/**
 * calendar-palette.ts
 * ───────────────────
 * Every calendar a person can see (their own and the ones shared with them) gets its
 * own colour on the grid. The grid library takes its colours once, at start, so a fixed
 * set of colour "slots" is registered up front and each calendar is given a slot: the
 * one nearest to the colour the owner chose, never the same slot twice while slots last.
 */

const BASE = [
  '#2b6cb0', // blue
  '#2f855a', // green
  '#c05621', // orange
  '#6b46c1', // purple
  '#b83280', // pink
  '#2c7a7b', // teal
  '#b7791f', // gold
  '#c53030', // red
  '#4a5568', // slate
  '#6b8e23', // olive
] as const;

type Rgb = [number, number, number];
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const mix = (hex: string, other: string, amount: number): string => {
  const a = toRgb(hex);
  const b = toRgb(other);
  return toHex(a.map((v, i) => v + (b[i] - v) * amount) as Rgb);
};

export interface Slot {
  key: string;
  main: string;
}

export const SLOTS: Slot[] = BASE.map((main, i) => ({ key: `cal${i}`, main }));

/** The grid library's own colour table: a soft chip in light mode, a deeper one in dark mode. */
export function slotColors(): Record<
  string,
  { colorName: string; lightColors: { main: string; container: string; onContainer: string }; darkColors: { main: string; container: string; onContainer: string } }
> {
  return Object.fromEntries(
    SLOTS.map(({ key, main }) => [
      key,
      {
        colorName: key,
        lightColors: { main, container: mix(main, '#ffffff', 0.84), onContainer: mix(main, '#000000', 0.55) },
        darkColors: { main: mix(main, '#ffffff', 0.4), container: mix(main, '#000000', 0.6), onContainer: mix(main, '#ffffff', 0.85) },
      },
    ])
  );
}

const distance = (a: string, b: string) => {
  const x = toRgb(a);
  const y = toRgb(b);
  return x.reduce((sum, v, i) => sum + (v - y[i]) ** 2, 0);
};
const isHex = (c: string | null | undefined): c is string => !!c && /^#[0-9a-fA-F]{6}$/.test(c);

/**
 * calendarId → slot key. Calendars are served in the order given, each taking the unused
 * slot nearest to its own colour (or the next free one when it has none).
 */
export function assignSlots(calendars: { calendarId: string; color?: string | null }[]): Record<string, string> {
  const taken = new Set<string>();
  const out: Record<string, string> = {};
  calendars.forEach((c, index) => {
    const free = SLOTS.filter((s) => !taken.has(s.key));
    const pool = free.length > 0 ? free : SLOTS;
    const pick = isHex(c.color)
      ? pool.reduce((best, s) => (distance(s.main, c.color!) < distance(best.main, c.color!) ? s : best))
      : pool[index % pool.length];
    taken.add(pick.key);
    out[c.calendarId] = pick.key;
  });
  return out;
}

export const slotMain = (key: string | undefined): string => SLOTS.find((s) => s.key === key)?.main ?? BASE[0];
