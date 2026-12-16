/**
 * people.ts
 * ─────────
 * Contacts, followers and people lookup over the backend's GraphQL API.
 *
 * From the backend's schema (social_types.ex): a contact is someone I chose to
 * keep, optionally filed under a type; following is one-way (the other person
 * sees me as a follower); `contactSuggestions` are followers I have not yet
 * added or dismissed.
 */
import { callOperation } from './gql';
import type { Account, Contact, ContactType, Follower, Following } from './operations.generated';

export type { Account, Contact, ContactType, Follower, Following };

const notNull = <T>(v: T | null | undefined): v is T => v != null;

export async function listContacts(token: string, contactType?: string): Promise<Contact[]> {
  return ((await callOperation('contacts', contactType ? { contactType } : {}, token)) ?? []).filter(notNull);
}

export async function listContactTypes(token: string): Promise<ContactType[]> {
  return ((await callOperation('contactTypes', {}, token)) ?? []).filter(notNull);
}

export async function createContactType(name: string, token: string, description?: string): Promise<ContactType> {
  const n = name.trim();
  if (!n) throw new Error('give the group a name');
  const made = await callOperation('createContactType', { name: n, ...(description ? { description } : {}) }, token);
  if (!made) throw new Error('createContactType returned nothing');
  return made;
}

export async function addContact(did: string, token: string, contactType?: string): Promise<Contact> {
  const made = await callOperation('addContact', { did, ...(contactType ? { contactType } : {}) }, token);
  if (!made) throw new Error('addContact returned nothing');
  return made;
}

export async function addContactFromFollower(did: string, token: string): Promise<Contact> {
  const made = await callOperation('addContactFromFollower', { did }, token);
  if (!made) throw new Error('addContactFromFollower returned nothing');
  return made;
}

export async function classifyContact(did: string, contactType: string, token: string): Promise<Contact> {
  const made = await callOperation('classifyContact', { did, contactType }, token);
  if (!made) throw new Error('classifyContact returned nothing');
  return made;
}

/** Every label of a contact (older answers carry only the single `contactType`). */
export const labelsOf = (c: Pick<Contact, 'labels' | 'contactType'>): string[] => {
  const all = (c.labels ?? []).filter((l): l is string => !!l);
  return all.length > 0 || c.labels ? all : c.contactType ? [c.contactType] : [];
};

/** Adds someone by their username (with or without @); the backend finds the person. */
export async function addContactByNickname(nickname: string, token: string, labels: string[] = []): Promise<Contact> {
  const made = await callOperation('addContactByNickname', { nickname, ...(labels.length ? { labels } : {}) }, token);
  if (!made) throw new Error('addContactByNickname returned nothing');
  return made;
}

/** Replaces all labels of a contact (at most 10). */
export async function setContactLabels(did: string, labels: string[], token: string): Promise<Contact> {
  const made = await callOperation('setContactLabels', { did, labels }, token);
  if (!made) throw new Error('setContactLabels returned nothing');
  return made;
}

/** My contacts as a vCard (.vcf) text, or only those with one label. */
export async function exportVcard(token: string, label?: string): Promise<string> {
  return (await callOperation('exportContacts', label ? { label } : {}, token)) ?? '';
}

/** Adds the people in a vCard text who are PRZMA users. */
export async function importVcard(vcard: string, token: string): Promise<{ added: number; already: number; notFound: string[] }> {
  const done = await callOperation('importContacts', { vcard }, token);
  if (!done) throw new Error('importContacts returned nothing');
  return { added: done.added ?? 0, already: done.already ?? 0, notFound: (done.notFound ?? []).filter((n): n is string => !!n) };
}

export async function removeContact(did: string, token: string): Promise<void> {
  await callOperation('removeContact', { did }, token);
}

export async function listSuggestions(token: string): Promise<Follower[]> {
  return ((await callOperation('contactSuggestions', {}, token)) ?? []).filter(notNull);
}

export async function dismissSuggestion(did: string, token: string): Promise<void> {
  await callOperation('dismissSuggestion', { did }, token);
}

export async function listFollowers(token: string): Promise<Follower[]> {
  return ((await callOperation('followers', {}, token)) ?? []).filter(notNull);
}

export async function listFollowing(token: string): Promise<Following[]> {
  return ((await callOperation('following', {}, token)) ?? []).filter(notNull);
}

export async function followUser(did: string, token: string): Promise<Following> {
  const made = await callOperation('followUser', { did }, token);
  if (!made) throw new Error('followUser returned nothing');
  return made;
}

export async function unfollowUser(did: string, token: string): Promise<void> {
  await callOperation('unfollowUser', { did }, token);
}

/** Finds a person by their nickname (the part after `did:przma:`). Null when there is no such person. */
export async function lookupUser(nickname: string, token: string): Promise<Account | null> {
  const n = nickname.trim().replace(/^did:przma:/, '');
  if (!n) throw new Error('enter a username');
  return (await callOperation('lookupUser', { nickname: n }, token)) ?? null;
}

/** What to call a contact in a list. */
export function contactLabel(c: { displayName?: string | null; nickname?: string | null; contactDid?: string | null }): string {
  return c.displayName || c.nickname || (c.contactDid ?? '').replace(/^did:przma:/, '') || 'Unknown';
}

export const shortDid = (did: string | null | undefined): string => (did ?? '').replace(/^did:przma:/, '');

// ── following needs approval ────────────────────────────────────────────
// followUser(did) answers `followStatus: "requested"`; the other person approves or denies. `followers` and
// `following` hold only accepted follows. My own pending requests are `sentFollowRequests`.

export type FollowState = 'none' | 'requested' | 'following';

/** A person found by searchUsers, with what I may do next. */
export interface FoundUser {
  did: string;
  nickname: string;
  displayName: string;
  isMe: boolean;
  followsMe: boolean;
  followState: FollowState;
}

const callSearch = (query: string, limit: number, after: string | undefined, token: string) =>
  callOperation('searchUsers', { query, limit, ...(after ? { after } : {}) }, token);

const toFollowState = (s: string | null | undefined): FollowState => (s === 'requested' || s === 'following' || s === 'active' || s === 'accepted' ? (s === 'requested' ? 'requested' : 'following') : 'none');

/** Active PRZMA users whose username contains `query` (empty = everyone), 20 at a time; pass the last username as `after`. */
export async function searchUsers(query: string, token: string, opts: { limit?: number; after?: string } = {}): Promise<FoundUser[]> {
  const rows = ((await callSearch(query.trim(), opts.limit ?? 20, opts.after, token)) ?? []).filter(notNull);
  return rows.map((r) => ({
    did: r.did ?? '',
    nickname: r.nickname || shortDid(r.did),
    displayName: r.displayName || r.nickname || shortDid(r.did),
    isMe: r.isMe === true,
    followsMe: r.followsMe === true,
    followState: toFollowState(r.followStatus),
  }));
}

/** People who asked to follow me and wait for my answer. */
export async function listFollowRequests(token: string): Promise<Follower[]> {
  return ((await callOperation('followRequests', {}, token)) ?? []).filter(notNull);
}

/** Follow requests I sent that are not answered yet. */
export async function listSentFollowRequests(token: string): Promise<Following[]> {
  return ((await callOperation('sentFollowRequests', {}, token)) ?? []).filter(notNull);
}

export async function approveFollowRequest(did: string, token: string): Promise<void> {
  await callOperation('approveFollowRequest', { did }, token);
}

export async function denyFollowRequest(did: string, token: string): Promise<void> {
  await callOperation('denyFollowRequest', { did }, token);
}

export async function cancelFollowRequest(did: string, token: string): Promise<void> {
  await callOperation('cancelFollowRequest', { did }, token);
}

/** Stops someone I approved from following me. */
export async function removeFollower(did: string, token: string): Promise<void> {
  await callOperation('removeFollower', { did }, token);
}
