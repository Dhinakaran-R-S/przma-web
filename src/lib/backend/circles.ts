/**
 * circles.ts
 * ──────────
 * Circles (group spaces) over the backend's GraphQL API.
 *
 * From the backend's schema (circle_types.ex): visibility is `private` or
 * `public`; roles are owner | admin | member | restricted | audience; and a
 * circle's messages are the same "activity" items chat uses, newest first.
 */
import { callOperation } from './gql';
import type { Activity, Circle, CircleMember, PublicCircle } from './operations.generated';
import { PAGE_SIZE, uploadAttachment, withClientId } from './chat';

export type { Circle, CircleMember, PublicCircle };

const notNull = <T>(v: T | null | undefined): v is T => v != null;

export const CIRCLE_VISIBILITY = ['private', 'public'] as const;
export type CircleVisibility = (typeof CIRCLE_VISIBILITY)[number];

export async function listMyCircles(token: string): Promise<Circle[]> {
  return ((await callOperation('myCircles', {}, token)) ?? []).filter(notNull);
}

export async function discoverCircles(token: string, limit = 20): Promise<PublicCircle[]> {
  return ((await callOperation('discoverCircles', { limit }, token)) ?? []).filter(notNull);
}

export interface NewCircle {
  name: string;
  visibility?: CircleVisibility;
  joinApprovalRequired?: boolean;
  maxMembers?: number;
  allowAudience?: boolean;
}

export async function createCircle(input: NewCircle, token: string): Promise<Circle> {
  const name = input.name.trim();
  if (!name) throw new Error('a circle needs a name');
  const made = await callOperation(
    'createCircle',
    {
      name,
      ...(input.visibility ? { visibility: input.visibility } : {}),
      ...(input.joinApprovalRequired != null ? { joinApprovalRequired: input.joinApprovalRequired } : {}),
      ...(input.maxMembers ? { maxMembers: input.maxMembers } : {}),
      ...(input.allowAudience != null ? { allowAudience: input.allowAudience } : {}),
    },
    token
  );
  if (!made) throw new Error('createCircle returned nothing');
  return made;
}

/**
 * The code itself, from whatever was typed or pasted: a bare code, or a whole invite link
 * ("https://site/join/f151d9e1fa8f", with or without a query or trailing slash).
 */
export function inviteCodeFrom(input: string): string {
  const text = input.trim();
  const inLink = /\/join\/([A-Za-z0-9_-]+)/.exec(text);
  return (inLink ? inLink[1] : text).replace(/[\s/?#].*$/, '');
}

/** The backend's refusal codes, in words. */
function circleRefusal(err: unknown): Error {
  const text = err instanceof Error ? err.message : String(err);
  if (/group_full/.test(text)) return new Error('This circle is full.');
  if (/audience_not_allowed/.test(text)) return new Error('This circle does not take a read-only audience.');
  if (/invite_expired/.test(text)) return new Error('This invite link has expired. Ask for a new one.');
  if (/invite_used_up/.test(text)) return new Error('This invite link has been used the most times it allows. Ask for a new one.');
  if (/invite_not_found|invite_revoked/.test(text)) return new Error('This invite link is not valid. It may have been switched off.');
  return err instanceof Error ? err : new Error(text);
}

/**
 * Joins with an invite code. `status` is `pending` when the owner must approve.
 * `asAudience` joins read-only (can read and react, not post).
 */
export async function joinCircle(inviteCode: string, token: string, asAudience = false) {
  const code = inviteCodeFrom(inviteCode);
  if (!code) throw new Error('enter an invite code');
  const res = await callOperation('joinCircle', { inviteCode: code, ...(asAudience ? { asAudience } : {}) }, token).catch((err) => {
    throw circleRefusal(err);
  });
  if (!res) throw new Error('joinCircle returned nothing');
  return res;
}

export async function followCircle(circleId: string, token: string) {
  return callOperation('followCircle', { circleId }, token);
}

export async function leaveCircle(circleId: string, token: string) {
  return callOperation('leaveCircle', { circleId }, token);
}

export async function listCircleMembers(circleId: string, token: string): Promise<CircleMember[]> {
  return ((await callOperation('circleMembers', { circleId }, token)) ?? []).filter(notNull);
}

/** Newest first, like every list on this backend. */
export async function loadCircleMessages(
  circleId: string,
  token: string,
  opts: { before?: string; limit?: number } = {}
): Promise<Activity[]> {
  const rows = await callOperation(
    'circleMessages',
    { circleId, limit: opts.limit ?? PAGE_SIZE, ...(opts.before ? { before: opts.before } : {}) },
    token
  );
  return (rows ?? []).filter(notNull);
}

export async function sendCircleMessage(circleId: string, content: string, token: string): Promise<Activity> {
  const text = content.trim();
  if (!text) throw new Error('message is empty');
  return withClientId(`${circleId}\n${text}`, async (clientId) => {
    const sent = await callOperation('sendCircleMessage', { circleId, content: text, clientId }, token);
    if (!sent) throw new Error('sendCircleMessage returned nothing');
    return sent;
  });
}

// ── administration (owner / admin) ──────────────────────────────────────

/** Roles an owner can give. `owner` itself only changes through transferOwnership. */
export const ASSIGNABLE_ROLES = ['admin', 'member', 'restricted', 'audience'] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/** Owner and admin run the circle: approve requests, remove or mute members, pin and delete messages. */
export const canManage = (role: string | null | undefined): boolean => role === 'owner' || role === 'admin';
export const isOwner = (role: string | null | undefined): boolean => role === 'owner';

export async function listPendingMembers(circleId: string, token: string): Promise<CircleMember[]> {
  return ((await callOperation('pendingMembers', { circleId }, token)) ?? []).filter(notNull);
}

export async function approveMember(circleId: string, memberDid: string, token: string) {
  return callOperation('approveMember', { circleId, memberDid }, token);
}

export async function denyMember(circleId: string, memberDid: string, token: string) {
  return callOperation('denyMember', { circleId, memberDid }, token);
}

/** Adds one of my contacts straight into the circle (owner or admin; no approval step). */
export async function addMember(circleId: string, memberDid: string, token: string) {
  return callOperation('addMember', { circleId, memberDid }, token);
}

export async function removeMember(circleId: string, memberDid: string, token: string) {
  return callOperation('removeMember', { circleId, memberDid }, token);
}

/** Sets a member to `restricted` (can read, cannot send). */
export async function muteMember(circleId: string, memberDid: string, token: string) {
  return callOperation('muteMember', { circleId, memberDid }, token);
}

/** A muted (`restricted`) member can post again. */
export async function unmuteMember(circleId: string, memberDid: string, token: string) {
  return callOperation('unmuteMember', { circleId, memberDid }, token);
}

export async function setMemberRole(circleId: string, memberDid: string, role: AssignableRole, token: string) {
  return callOperation('updateMemberRole', { circleId, memberDid, role }, token);
}

export async function transferOwnership(circleId: string, newOwnerDid: string, token: string) {
  return callOperation('transferOwnership', { circleId, newOwnerDid }, token);
}

export interface CircleChanges {
  name?: string;
  visibility?: CircleVisibility;
  joinApprovalRequired?: boolean;
  maxMembers?: number;
  allowAudience?: boolean;
}

export async function updateCircle(circleId: string, changes: CircleChanges, token: string): Promise<Circle> {
  const name = changes.name?.trim();
  if (changes.name !== undefined && !name) throw new Error('a circle needs a name');
  const made = await callOperation(
    'updateCircle',
    {
      circleId,
      ...(name ? { name } : {}),
      ...(changes.visibility ? { visibility: changes.visibility } : {}),
      ...(changes.joinApprovalRequired != null ? { joinApprovalRequired: changes.joinApprovalRequired } : {}),
      ...(changes.maxMembers ? { maxMembers: changes.maxMembers } : {}),
      ...(changes.allowAudience != null ? { allowAudience: changes.allowAudience } : {}),
    },
    token
  );
  if (!made) throw new Error('updateCircle returned nothing');
  return made;
}

export async function deleteCircle(circleId: string, token: string) {
  return callOperation('deleteCircle', { circleId }, token);
}

export async function listPins(circleId: string, token: string) {
  return ((await callOperation('circlePins', { circleId }, token)) ?? []).filter(notNull);
}

export async function pinMessage(circleId: string, messageId: string, token: string) {
  return callOperation('pinMessage', { circleId, messageId }, token);
}

export async function unpinMessage(circleId: string, messageId: string, token: string) {
  return callOperation('unpinMessage', { circleId, messageId }, token);
}

/** Removes a circle message for everyone (the sender, or an owner/admin). */
export async function deleteCircleMessage(circleId: string, messageId: string, token: string) {
  return callOperation('deleteCircleMessage', { circleId, messageId }, token);
}

/** Sends a file into a circle. */
export async function sendCircleFile(circleId: string, file: File, token: string, voice?: { durationMs: number }): Promise<Activity> {
  const objectCas = await uploadAttachment(file, token);
  return withClientId(`${circleId}\n${objectCas}`, async (clientId) => {
    const sent = await callOperation(
      'sendCircleMessage',
      {
        circleId,
        objectCas,
        objectName: file.name,
        objectMime: file.type || 'application/octet-stream',
        clientId,
        ...(voice ? { voice: true, durationMs: Math.round(voice.durationMs) } : {}),
      },
      token
    );
    if (!sent) throw new Error('sendCircleMessage returned nothing');
    return sent;
  });
}

/** Roles that may send; `restricted` and `audience` can only read. */
export function canPost(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin' || role === 'member';
}

/** Tells the other members I am typing. Live only: nothing is stored. */
export async function sendTyping(circleId: string, token: string): Promise<void> {
  await callOperation('circleTyping', { circleId }, token);
}

// ── invite links (owner / admin create them; anyone signed in can open one) ─────────────────────────
// {app}/join/{code}: the page shows circleInvitePreview, then the ordinary joinCircle(inviteCode). The circle's own
// original invite code keeps working; links add an expiry (1 hour to 30 days), a use limit and a read-only option.

export type { CircleInviteLink, CircleInvitePreview } from './operations.generated';
import type { CircleInviteLink, CircleInvitePreview } from './operations.generated';

export interface InviteLinkOptions {
  expiresInHours?: number;
  maxUses?: number;
  /** Everyone who joins through this link can read and react but not post. */
  asAudience?: boolean;
}

export async function createInviteLink(circleId: string, opts: InviteLinkOptions, token: string): Promise<CircleInviteLink> {
  const made = await callOperation(
    'createCircleInviteLink',
    {
      circleId,
      ...(opts.expiresInHours ? { expiresInHours: Math.round(opts.expiresInHours) } : {}),
      ...(opts.maxUses && opts.maxUses > 0 ? { maxUses: Math.round(opts.maxUses) } : {}),
      ...(opts.asAudience ? { asAudience: true } : {}),
    },
    token
  ).catch((err) => {
    throw circleRefusal(err);
  });
  if (!made) throw new Error('createCircleInviteLink returned nothing');
  return made;
}

export async function listInviteLinks(circleId: string, token: string): Promise<CircleInviteLink[]> {
  return ((await callOperation('circleInviteLinks', { circleId }, token)) ?? []).filter(notNull);
}

export async function revokeInviteLink(circleId: string, code: string, token: string): Promise<void> {
  await callOperation('revokeCircleInviteLink', { circleId, code }, token).catch((err) => {
    throw circleRefusal(err);
  });
}

/** What a link opens, before joining. */
export async function previewInvite(code: string, token: string): Promise<CircleInvitePreview> {
  const found = await callOperation('circleInvitePreview', { code: code.trim() }, token).catch((err) => {
    throw circleRefusal(err);
  });
  if (!found) throw new Error('This invite link is not valid any more.');
  return found;
}

/** The address to give people: this site's /join/{code}. */
export function inviteLinkUrl(code: string, origin = typeof window === 'undefined' ? '' : window.location.origin): string {
  return `${origin}/join/${code}`;
}

/** Sends this circle's invite inside the app to people and/or other circles (owner or admin; at most 50). */
export async function shareCircleInvite(circleId: string, to: { dids: string[]; circleIds: string[] }, token: string): Promise<{ sent: number; failed: { target: string; reason: string }[] }> {
  if (to.dids.length + to.circleIds.length > 50) throw new Error('At most 50 people and circles at a time.');
  const res = await callOperation('shareCircleInvite', { circleId, ...(to.dids.length ? { toDids: to.dids } : {}), ...(to.circleIds.length ? { groupIds: to.circleIds } : {}) }, token);
  if (!res) throw new Error('shareCircleInvite returned nothing');
  return { sent: res.sent ?? 0, failed: (res.failed ?? []).flatMap((f) => (f?.target ? [{ target: f.target, reason: f.reason ?? 'unknown' }] : [])) };
}
