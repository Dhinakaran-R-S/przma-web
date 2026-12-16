/** Moving contacts in and out as a CSV file: nickname, name, label. */
import { addContact, labelsOf, lookupUser, setContactLabels, shortDid, type Contact } from './people';
import { labelName } from './contact-labels';

const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function contactsToCsv(contacts: Contact[]): string {
  const rows = contacts.map((c) => [shortDid(c.contactDid), c.displayName ?? '', labelsOf(c).map(labelName).join('; '), c.source ?? ''].map((v) => quote(String(v))).join(','));
  return ['nickname,name,label,added_by', ...rows].join('\n') + '\n';
}

export interface ImportRow {
  nickname: string;
  label?: string;
}

const NICKNAME = /^[A-Za-z0-9._-]{2,64}$/;

/** Reads a CSV with a "nickname" (or "username") column, or a plain list with one nickname per line. */
export function parseContacts(text: string): ImportRow[] {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return [];
  const split = (line: string) => line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
  const head = split(lines[0]).map((h) => h.toLowerCase());
  const col = head.findIndex((h) => h === 'nickname' || h === 'username');
  const labelCol = head.indexOf('label');
  const body = col >= 0 ? lines.slice(1) : lines;
  const seen = new Set<string>();
  const out: ImportRow[] = [];
  for (const line of body) {
    const cells = split(line);
    const nickname = (cells[col >= 0 ? col : 0] ?? '').replace(/^@/, '').replace(/^did:przma:/, '');
    if (!NICKNAME.test(nickname) || seen.has(nickname.toLowerCase())) continue;
    seen.add(nickname.toLowerCase());
    const label = labelCol >= 0 ? cells[labelCol] : undefined;
    out.push({ nickname, ...(label ? { label } : {}) });
  }
  return out;
}

export interface ImportResult {
  added: string[];
  alreadyThere: string[];
  notFound: string[];
  failed: string[];
}

/** At most this many in one go: each one asks the backend twice, and it limits how fast. */
export const IMPORT_LIMIT = 50;

export async function importContacts(
  rows: ImportRow[],
  existing: Set<string>,
  token: string,
  labels: string[],
  onProgress?: (done: number, total: number) => void
): Promise<ImportResult> {
  const result: ImportResult = { added: [], alreadyThere: [], notFound: [], failed: [] };
  const todo = rows.slice(0, IMPORT_LIMIT);
  let done = 0;
  for (const row of todo) {
    try {
      const person = await lookupUser(row.nickname, token);
      if (!person?.did) result.notFound.push(row.nickname);
      else if (existing.has(person.did)) result.alreadyThere.push(row.nickname);
      else {
        await addContact(person.did, token);
        // Several labels may be written "Family; Business".
        const wanted = (row.label ?? '').split(';').map((l) => l.trim().toLowerCase().replace(/ /g, '_'));
        const slugs = labels.filter((l) => wanted.includes(l.toLowerCase()));
        if (slugs.length) await setContactLabels(person.did, slugs, token).catch(() => undefined);
        result.added.push(row.nickname);
      }
    } catch {
      result.failed.push(row.nickname);
    }
    onProgress?.(++done, todo.length);
  }
  return result;
}
