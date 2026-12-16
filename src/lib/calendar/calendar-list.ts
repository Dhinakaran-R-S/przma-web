/**
 * calendar-list.ts
 * ────────────────
 * The calendars shown on the timeline: mine first, then the ones shared with me, each with a
 * color slot, who owns it, and whether I may add events to it.
 */
import { nameFor } from '@/lib/app-shell/names';
import type { GqlCalendar } from './graphql-calendar-client';
import { assignSlots } from './calendar-palette';

export interface CalendarInfo {
  calendarId: string;
  name: string;
  /** Color slot of the grid (see calendar-palette.ts). */
  slot: string;
  owned: boolean;
  ownerDid: string;
  role: 'owner' | 'editor' | 'viewer';
  /** Short name of the owner, for calendars that are not mine. */
  ownerName: string;
  canAdd: boolean;
  isDefault: boolean;
  type: string;
}


export function toCalendarInfos(calendars: GqlCalendar[], myDid: string): CalendarInfo[] {
  const usable = calendars.filter((c) => c.status !== 'archived');
  // Mine first (the default one at the top), then shared ones by name: stable, so colors do not jump around.
  const ordered = [...usable].sort((a, b) => {
    const mine = Number(b.ownerDid === myDid) - Number(a.ownerDid === myDid);
    return mine || Number(!!b.isDefault) - Number(!!a.isDefault) || a.name.localeCompare(b.name) || a.calendarId.localeCompare(b.calendarId);
  });
  const slots = assignSlots(ordered);
  return ordered.map((c) => {
    const owned = c.ownerDid === myDid || c.myRole === 'owner';
    const role = owned ? 'owner' : c.myRole === 'editor' ? 'editor' : 'viewer';
    return {
      calendarId: c.calendarId,
      name: c.name,
      slot: slots[c.calendarId],
      owned,
      ownerDid: c.ownerDid,
      role,
      ownerName: owned ? 'You' : nameFor(c.ownerDid),
      canAdd: role !== 'viewer',
      isDefault: !!c.isDefault,
      type: c.calendarType,
    };
  });
}

/** What to call a calendar: its name, and whose it is when it is not mine. */
export const calendarLabel = (c: Pick<CalendarInfo, 'name' | 'owned' | 'ownerName'>): string =>
  c.owned ? c.name : `${c.name} · ${c.ownerName}`;
