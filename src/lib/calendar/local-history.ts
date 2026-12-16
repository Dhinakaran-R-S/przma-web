/**
 * Trash and history kept in THIS browser. The backend has no way to bring a cancelled schedule back and keeps no list
 * of changes, so restoring makes a new copy, and history covers only what was done here.
 */
import type { CalendarEventInput } from './graphql-calendar-client';

export interface TrashEntry {
  key: string;
  at: number;
  calendarId: string;
  title: string;
  input: CalendarEventInput;
  guests: string[];
}

export interface HistoryEntry {
  at: number;
  action: 'Added' | 'Changed' | 'Moved' | 'Cancelled' | 'Restored';
  title: string;
}

export const TRASH_DAYS = 30;
const HISTORY_LIMIT = 100;

function read<T>(key: string): T[] {
  try {
    const list = JSON.parse(window.localStorage.getItem(key) ?? '[]');
    return Array.isArray(list) ? (list as T[]) : [];
  } catch {
    return [];
  }
}
function write<T>(key: string, list: T[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(list));
  } catch {
    /* storage full or switched off: nothing is kept */
  }
}

const trashKey = (did: string) => `przma.calendar.trash.${did}`;
const historyKey = (did: string) => `przma.calendar.history.${did}`;

export const readTrash = (did: string, now = Date.now()): TrashEntry[] =>
  read<TrashEntry>(trashKey(did)).filter((t) => now - t.at < TRASH_DAYS * 86400000);

export const addToTrash = (did: string, entry: TrashEntry): void => write(trashKey(did), [entry, ...readTrash(did)].slice(0, 100));

export const removeFromTrash = (did: string, key: string): void => write(trashKey(did), readTrash(did).filter((t) => t.key !== key));

export const readHistory = (did: string): HistoryEntry[] => read<HistoryEntry>(historyKey(did));

export const addHistory = (did: string, action: HistoryEntry['action'], title: string): void =>
  write(historyKey(did), [{ at: Date.now(), action, title }, ...readHistory(did)].slice(0, HISTORY_LIMIT));
