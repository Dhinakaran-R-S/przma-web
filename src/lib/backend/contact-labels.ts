/**
 * Contact labels. A contact can have several. The backend builds in favourite, friend, family, business, colleague, related_person
 * and ai_contact, and the person can add their own. "Favourite" and "Business" are only made here if the list lacks them.
 */
import { createContactType, listContactTypes, type ContactType } from './people';

export const STARTER_LABELS = ['Favourite', 'Business'] as const;
/** The ones the Contacts screen always offers as quick filters, in this order. */
export const QUICK_LABELS = ['favourite', 'family', 'friend', 'business'] as const;

export const labelName = (slug: string | null | undefined): string => {
  const text = (slug ?? '').replace(/_/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
};

const made = new Set<string>();

/** Makes Favourite and Business if the person does not have them yet. Returns the label list as it stands afterwards. */
export async function withStarterLabels(types: ContactType[], token: string): Promise<ContactType[]> {
  const have = new Set(types.map((t) => (t.name ?? '').toLowerCase()));
  const missing = STARTER_LABELS.filter((l) => !have.has(l.toLowerCase()) && !made.has(l));
  if (missing.length === 0) return types;
  for (const label of missing) {
    made.add(label); // not tried again this session, whatever happens
    await createContactType(label, token).catch(() => undefined);
  }
  return listContactTypes(token).catch(() => types);
}
