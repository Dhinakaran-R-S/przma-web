'use client';

import { avatarColor } from '@/lib/app-shell/avatar-color';
import { nameFor, useNames } from '@/lib/app-shell/names';
import InviteLinksDialog from './InviteLinksDialog';
import PickRecipients from '@/components/chat/PickRecipients';
import type { CardActions } from '@/components/chat/MessageCard';
import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from '@/components/app-shell/Icon';
import ConversationView, { type MessageAction } from '@/components/chat/ConversationView';
import {
  PAGE_SIZE,
  markThreadRead,
  circleThreadKey,
  mergeMessages,
  toChronological,
  type Activity,
  forwardMessage,
  sendSummary,
  sendToEach,
} from '@/lib/backend/chat';
import {
  ASSIGNABLE_ROLES,
  CIRCLE_VISIBILITY,
  addMember,
  approveMember,
  canManage,
  canPost,
  createCircle,
  deleteCircle,
  deleteCircleMessage,
  denyMember,
  discoverCircles,
  followCircle,
  isOwner,
  joinCircle,
  leaveCircle,
  listCircleMembers,
  listMyCircles,
  listPendingMembers,
  listPins,
  loadCircleMessages,
  muteMember,
  pinMessage,
  removeMember,
  sendCircleFile,
  sendCircleMessage,
  sendTyping,
  setMemberRole,
  transferOwnership,
  unmuteMember,
  unpinMessage,
  updateCircle,
  type AssignableRole,
  type Circle,
  type CircleMember,
  type CircleVisibility,
  type PublicCircle,
  shareCircleInvite,
} from '@/lib/backend/circles';
import { downloadAttachment, fetchAttachment } from '@/lib/backend/attachments';
import { addContact, contactLabel, listContacts, type Contact } from '@/lib/backend/people';
import { useBackendSubscription } from '@/lib/backend/useBackendSubscription';
import { useFallbackPoll } from '@/lib/backend/useFallbackPoll';
import { reactToMessage } from '@/lib/backend/chat-extra';
import { applyReaction, refreshFrom } from '@/lib/backend/message-state';
import { useChatLive } from '@/lib/app-shell/ChatLiveContext';
import { isTabVisible, setActiveThread } from '@/lib/backend/active-chat';
import { unreadChanged } from '@/lib/backend/unread-events';
import { usePresence } from '@/lib/app-shell/usePresence';
import { OnlineDot, PresenceText } from '@/components/chat/Presence';
import { noteAction } from '@/lib/note-action';
import Choices from '@/components/app-shell/Choices';
import InviteMenu from './InviteMenu';

const VISIBILITY_CHOICES = CIRCLE_VISIBILITY.map((v) => ({ value: v, label: v === 'private' ? 'Private — invite only' : 'Public — anyone can follow' }));

const initials = (name: string | null | undefined) => (name ?? '?').trim().slice(0, 2).toUpperCase() || '?';
const ROLE_LABEL: Record<string, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', restricted: 'Muted', audience: 'Read-only' };
const ROLE_ABOUT: Record<string, string> = {
  admin: 'Can invite and remove people and change roles.',
  member: 'Can read, post and react.',
  restricted: 'Muted: can read and react, but not post.',
  audience: 'Read-only: can read and react, but not post.',
};
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const nameOf = nameFor;

export default function CirclesContainer({ did, token, openId }: { did: string; token: string; /** Opens this circle as soon as the list is loaded (a link from Chats). */ openId?: string }) {
  const [circles, setCircles] = useState<Circle[]>([]);
  const [discover, setDiscover] = useState<PublicCircle[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<Circle | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [showLinks, setShowLinks] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [forwarding, setForwarding] = useState<string | null>(null); // the message being forwarded
  const [tab, setTab] = useState<'chat' | 'members'>('chat');
  const [messages, setMessages] = useState<Activity[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [members, setMembers] = useState<CircleMember[]>([]);
  const [pending, setPending] = useState<CircleMember[]>([]);
  // Online dots on the member list (only asked while it is on screen).
  const statuses = usePresence(tab === 'members' ? members.map((m) => m.memberDid) : [], token);
  useNames([...members.map((m) => m.memberDid), ...pending.map((m) => m.memberDid), ...messages.map((m) => m.actorDid)], token);
  const [pinned, setPinned] = useState<Set<string>>(new Set());
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [toAdd, setToAdd] = useState('');
  const [dialog, setDialog] = useState<'create' | 'join' | 'edit' | null>(null);
  const selectedRef = useRef<Circle | null>(null);
  selectedRef.current = selected;
  // The open circle is the one being read: its messages never count as unread.
  useEffect(() => {
    setActiveThread(selected?.circleId ? circleThreadKey(selected.circleId) : null);
    return () => setActiveThread(null);
  }, [selected?.circleId]);
  const [typing, setTyping] = useState<string | null>(null);

  // "ann is typing…" fades on its own, and never carries over to another circle.
  useEffect(() => {
    if (!typing) return;
    const timer = setTimeout(() => setTyping(null), 5000);
    return () => clearTimeout(timer);
  }, [typing]);
  useEffect(() => setTyping(null), [selected?.circleId]);

  const [openMember, setOpenMember] = useState<string | null>(null);
  const manager = canManage(selected?.myRole);
  const owner = isOwner(selected?.myRole);

  const loadLists = useCallback(async () => {
    try {
      const [mine, pub] = await Promise.all([
        listMyCircles(token),
        // Discovery is a nicety: if it fails the rest of the screen should still work.
        discoverCircles(token).catch(() => [] as PublicCircle[]),
      ]);
      setCircles(mine);
      setDiscover(pub);
      setStatus('ready');
      setError(null);
    } catch (err) {
      setStatus('error');
      setError(message(err));
    }
  }, [token]);

  useEffect(() => {
    void loadLists();
  }, [loadLists]);

  const reloadMessages = useCallback(
    async (circleId: string) => {
      const page = await loadCircleMessages(circleId, token);
      // refreshFrom: reactions may have changed on messages already on screen.
      setMessages((cur) => mergeMessages(refreshFrom(cur, page), page));
      setHasMore(page.length >= PAGE_SIZE);
    },
    [token]
  );

  const reloadMembers = useCallback(
    async (circleId: string) => setMembers(await listCircleMembers(circleId, token)),
    [token]
  );

  const reloadPending = useCallback(
    async (circleId: string) => setPending(await listPendingMembers(circleId, token)),
    [token]
  );

  const reloadPins = useCallback(
    async (circleId: string) =>
      setPinned(new Set((await listPins(circleId, token)).filter((p) => p.status !== 'unpinned').map((p) => p.messageId ?? ''))),
    [token]
  );

  const openedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!openId || status !== 'ready' || openedFor.current === openId) return;
    const wanted = circles.find((c) => c.circleId === openId);
    if (!wanted) return;
    openedFor.current = openId;
    void openCircle(wanted);
    // openCircle only uses state setters and `token`; opening once per link is intended
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, status, circles]);

  async function openCircle(c: Circle) {
    setSelected(c);
    setTab('chat');
    setMessages([]);
    setMembers([]);
    setPending([]);
    setPinned(new Set());
    setHasMore(false);
    setError(null);
    setNotice(null);
    if (!c.circleId) return;
    try {
      const page = await loadCircleMessages(c.circleId, token);
      setMessages(toChronological(page));
      setHasMore(page.length >= PAGE_SIZE);
      await markThreadRead(circleThreadKey(c.circleId), token).catch(() => undefined);
    } catch (err) {
      setError(message(err));
    }
    // Pins are decoration and pending requests are for managers: neither may break the chat.
    void reloadPins(c.circleId).catch(() => undefined);
    if (canManage(c.myRole)) void reloadPending(c.circleId).catch(() => undefined);
  }

  async function showMembers() {
    setTab('members');
    if (!selected?.circleId) return;
    try {
      await reloadMembers(selected.circleId);
      if (manager) {
        await reloadPending(selected.circleId);
        // Only needed for the "add a contact" box: if it fails the rest still works.
        setContacts(await listContacts(token).catch(() => []));
      }
    } catch (err) {
      setError(message(err));
    }
  }

  const cards: CardActions = {
    addContact: async (who) => void (await addContact(who, token)),
    join: async (code) => {
      const res = await joinCircle(code, token);
      void loadLists();
      return res.status ?? 'active';
    },
  };

  async function loadEarlier() {
    if (!selected?.circleId || messages.length === 0) return;
    setLoadingMore(true);
    try {
      const page = await loadCircleMessages(selected.circleId, token, { before: messages[0].id ?? undefined });
      setMessages((cur) => mergeMessages(cur, page));
      setHasMore(page.length >= PAGE_SIZE);
    } catch (err) {
      setError(message(err));
    } finally {
      setLoadingMore(false);
    }
  }

  async function send(text: string) {
    if (!selected?.circleId) return;
    // Shown in the circle at once as "sending"; the backend's copy takes its place when it answers.
    const pending = {
      id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      direction: 'out',
      actorDid: did,
      category: 'circle_message',
      content: text,
      status: 'sending',
      sentAt: Date.now() * 1000,
      reactions: [],
    } as Activity;
    setMessages((cur) => mergeMessages(cur, [pending]));
    try {
      const sent = await sendCircleMessage(selected.circleId, text, token);
      setMessages((cur) => mergeMessages(
        cur.filter((m) => m.id !== pending.id),
        [sent]
      ));
    } catch (err) {
      setMessages((cur) => cur.filter((m) => m.id !== pending.id));
      throw err;
    }
    noteAction(did, 'Send', `Sent a message in circle "${selected.name}"`, 'Circle', selected.circleId);
  }

  async function attach(file: File) {
    if (!selected?.circleId) return;
    const sent = await sendCircleFile(selected.circleId, file, token);
    setMessages((cur) => mergeMessages(cur, [sent]));
    noteAction(did, 'Send', `Sent a file in circle "${selected.name}"`, 'Circle', selected.circleId);
  }

  async function react(m: Activity, emoji: string | null) {
    if (!selected?.circleId || !m.id) return;
    const before = messages;
    setMessages((cur) => applyReaction(cur, m.id!, did, emoji)); // now
    try {
      await reactToMessage(circleThreadKey(selected.circleId), m.id, emoji, token);
    } catch (err) {
      setMessages(before);
      throw err;
    }
  }

  // Reactions of others, and my own messages from another device, come over the chat channel.
  const subscribeToChat = useChatLive()?.subscribe;
  useEffect(
    () =>
      subscribeToChat?.((event) => {
        const circleId = selectedRef.current?.circleId;
        if (!circleId) return;
        if (event.type === 'reaction' && event.threadKey === circleThreadKey(circleId)) {
          setMessages((cur) => applyReaction(cur, event.id, event.did, event.emoji, event.at));
        }
        if (event.type === 'message' && event.message.direction === 'out' && event.message.circleId === circleId) {
          setMessages((cur) => mergeMessages(cur, [event.message]));
        }
      }),
    [subscribeToChat]
  );

  async function leave() {
    if (!selected?.circleId) return;
    try {
      await leaveCircle(selected.circleId, token);
      noteAction(did, 'Leave', `Left circle "${selected.name}"`, 'Circle', selected.circleId);
      setSelected(null);
      await loadLists();
    } catch (err) {
      setError(message(err));
    }
  }

  async function remove() {
    if (!selected?.circleId) return;
    if (!window.confirm(`Delete “${selected.name}” for everyone? This cannot be undone.`)) return;
    try {
      await deleteCircle(selected.circleId, token);
      noteAction(did, 'Delete', `Deleted circle "${selected.name}"`, 'Circle', selected.circleId);
      setSelected(null);
      await loadLists();
    } catch (err) {
      setError(message(err));
    }
  }

  async function follow(c: PublicCircle) {
    if (!c.circleId) return;
    try {
      await followCircle(c.circleId, token);
      setNotice(`You now follow ${c.name ?? 'this circle'}.`);
      await loadLists();
    } catch (err) {
      setError(message(err));
    }
  }

  /** Runs a member-management step, then refreshes both lists; a refusal is shown, not thrown. */
  async function manage(step: () => Promise<unknown>) {
    if (!selected?.circleId) return;
    setError(null);
    try {
      await step();
      await Promise.all([reloadMembers(selected.circleId), reloadPending(selected.circleId)]);
    } catch (err) {
      setError(message(err));
    }
  }

  function messageActions(m: Activity): MessageAction[] {
    const circleId = selected?.circleId;
    const id = m.id;
    if (!circleId || !id) return [];
    const mine = m.direction === 'out' || m.actorDid === did;
    const list: MessageAction[] = [];
    if (!id.startsWith('pending-')) list.push({ key: 'forward', label: 'Forward', run: async () => setForwarding(id) });
    if (m.objectCas) {
      list.push({ key: 'download', label: 'Download', run: () => downloadAttachment(circleThreadKey(circleId), id, m.objectName, token) });
    }
    if (manager) {
      const isPinned = pinned.has(id);
      list.push({
        key: isPinned ? 'unpin' : 'pin',
        label: isPinned ? 'Unpin' : 'Pin',
        run: async () => {
          await (isPinned ? unpinMessage(circleId, id, token) : pinMessage(circleId, id, token));
          await reloadPins(circleId);
        },
      });
    }
    if (mine || manager) {
      list.push({
        key: 'delete',
        label: 'Delete',
        danger: true,
        run: async () => {
          await deleteCircleMessage(circleId, id, token);
          setMessages((cur) => cur.filter((x) => x.id !== id));
        },
      });
    }
    return list;
  }

  // Live: new messages, membership changes, pins and join requests in the open circle.
  const catchUp = () => {
    const circleId = selectedRef.current?.circleId;
    if (circleId) void reloadMessages(circleId).catch(() => undefined);
  };

  const live = useBackendSubscription(
    'circleEvent',
    { circleId: selected?.circleId ?? '' },
    (ev) => {
      const cur = selectedRef.current;
      if (!cur?.circleId) return;
      const swallow = () => undefined;
      if (ev.event === 'typing') {
        if (ev.actorDid && ev.actorDid !== did) setTyping(nameOf(ev.actorDid));
      } else if (ev.event === 'new_message') {
        setTyping(null);
        void reloadMessages(cur.circleId).catch(swallow);
        // I am looking at this circle: what just arrived is read.
        if (isTabVisible()) void markThreadRead(circleThreadKey(cur.circleId), token).then(unreadChanged).catch(swallow);
      } else if (ev.event === 'message_deleted') {
        void loadCircleMessages(cur.circleId, token).then((p) => setMessages(toChronological(p))).catch(swallow);
      } else if (ev.event === 'message_pinned' || ev.event === 'message_unpinned') {
        void reloadPins(cur.circleId).catch(swallow);
      } else if (ev.event === 'join_requested') {
        if (canManage(cur.myRole)) void reloadPending(cur.circleId).catch(swallow);
      } else if (ev.event?.startsWith('member') || ev.event === 'role_changed' || ev.event === 'ownership_transferred') {
        void reloadMembers(cur.circleId).catch(swallow);
      }
    },
    token,
    !!selected?.circleId,
    catchUp
  );
  const offline = useFallbackPoll(live, !!selected?.circleId, catchUp);

  // ── detail ───────────────────────────────────────────────────────────
  if (selected) {
    return (
      <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {offline && (
          <p className="oli-hint" data-testid="live-offline" style={{ margin: '0 15px' }}>
            Live connection is down. Checking for new messages every few seconds.
          </p>
        )}
        <div className="oli-detail-header" style={{ padding: '8px 15px', gap: 8 }}>
          <button className="oli-btn-icon" onClick={() => { setSelected(null); setError(null); void loadLists(); }} aria-label="Back to circles" data-testid="circle-back">
            <Icon name="arrow-left" size={18} />
          </button>
          <span className="oli-detail-avatar" style={{ background: avatarColor(selected.name) }}>{initials(selected.name)}</span>
          <div className="oli-detail-who">
            <h2 className="oli-detail-title" style={{ margin: 0 }}>{selected.name}</h2>
            <div className="oli-detail-sub">
              {selected.myRole && <span className="oli-role-pill">{selected.myRole}</span>} {selected.memberCount ?? 0} members · {selected.visibility}
            </div>
          </div>
          {manager && <button className="oli-btn oli-btn-sm oli-btn-primary" onClick={() => setInviteOpen(true)} data-testid="invite-open"><Icon name="plus" size={14} /> Invite</button>}
          {owner ? (
            <>
              <button className="oli-btn oli-btn-sm" onClick={() => setDialog('edit')} data-testid="circle-edit">Edit</button>
              <button className="oli-btn oli-btn-sm oli-btn-danger" onClick={() => void remove()} data-testid="circle-delete">Delete</button>
            </>
          ) : (
            <button className="oli-btn oli-btn-sm oli-btn-danger" onClick={() => void leave()} data-testid="circle-leave">Leave</button>
          )}
        </div>

        {inviteOpen && manager && (
          <InviteMenu circleName={selected.name ?? 'this circle'} code={selected.inviteCode} onLinks={() => setShowLinks(true)} onSend={() => setInviting(true)} onClose={() => setInviteOpen(false)} />
        )}
        {inviting && selected.circleId && (
          <PickRecipients
            title={`Invite to ${selected.name ?? 'this circle'}`}
            confirmLabel="Send invite"
            token={token}
            multiple
            exclude={[did, selected.circleId]}
            onConfirm={async (to) => {
              const res = await shareCircleInvite(selected.circleId!, to, token);
              const nameOfTarget = (t: string) => circles.find((c) => c.circleId === t)?.name ?? nameOf(t);
              return [`Invite sent to ${res.sent}.`, ...res.failed.map((f) => `Not sent to ${nameOfTarget(f.target)}: ${f.reason.replace(/_/g, ' ')}.`)].join('\n');
            }}
            onClose={() => setInviting(false)}
          />
        )}
        {forwarding && selected.circleId && (
          <PickRecipients
            title="Forward to"
            confirmLabel="Forward"
            token={token}
            multiple
            exclude={[did]}
            onConfirm={async ({ dids, circleIds }) => {
              const { done, failed } = await sendToEach([...dids, ...circleIds.map((c) => `c:${c}`)], (t) =>
                forwardMessage(circleThreadKey(selected.circleId!), forwarding, t.startsWith('c:') ? { circleId: t.slice(2) } : { toDid: t }, token)
              );
              const here = done.filter((s) => s.threadKey === circleThreadKey(selected.circleId!));
              if (here.length) setMessages((cur) => mergeMessages(cur, here));
              if (done.length) setNotice(`Forwarded to ${done.length}.`);
              return sendSummary('Forwarded', done.length, failed, (t) => (t.startsWith('c:') ? (circles.find((c) => c.circleId === t.slice(2))?.name ?? 'a circle') : nameOf(t))) ?? undefined;
            }}
            onClose={() => setForwarding(null)}
          />
        )}
        {showLinks && selected && (
          <InviteLinksDialog circleId={selected.circleId ?? ''} circleName={selected.name ?? 'this circle'} token={token} onClose={() => setShowLinks(false)} />
        )}

        <div className="oli-detail-tabs" style={{ padding: '0 15px' }}>
          <button className={`oli-detail-tab${tab === 'chat' ? ' active' : ''}`} onClick={() => setTab('chat')}>Chat</button>
          <button className={`oli-detail-tab${tab === 'members' ? ' active' : ''}`} onClick={() => void showMembers()} data-testid="tab-members">
            Members{pending.length > 0 ? ` (${pending.length} waiting)` : ''}
          </button>
        </div>

        {error && <div className="auth-msg error" role="alert" style={{ margin: '4px 15px' }}>{error}</div>}

        {tab === 'chat' ? (
          <div className="oli-chat-body">
            <ConversationView
              typingText={typing ? `${typing} is typing…` : null}
              onTyping={() => {
                if (selected.circleId) void sendTyping(selected.circleId, token).catch(() => undefined);
              }}
              messages={messages}
              myDid={did}
              onSend={send}
              canSend={canPost(selected.myRole)}
              emptyText="No messages in this circle yet."
              hasMore={hasMore}
              loadingMore={loadingMore}
              onLoadMore={loadEarlier}
              messageActions={messageActions}
              cardActions={cards}
              pinnedIds={pinned}
              onAttach={canPost(selected.myRole) ? attach : undefined}
              onVoice={
                canPost(selected.myRole)
                  ? async (file, durationMs) => {
                      const sent = await sendCircleFile(selected.circleId!, file, token, { durationMs });
                      setMessages((cur) => mergeMessages(cur, [sent]));
                    }
                  : undefined
              }
              onFetchFile={(m) => (m.id ? fetchAttachment(circleThreadKey(selected.circleId!), m.id, token) : Promise.reject(new Error('this file cannot be opened')))}
              // Every member can react, a read-only audience too.
              onReact={react}
            />
          </div>
        ) : (
          <div className="oli-circle-scroll" style={{ padding: '8px 15px' }} data-testid="member-list">
            {manager && pending.length > 0 && (
              <div data-testid="pending-list">
                <div className="oli-section-title">Waiting for approval</div>
                {pending.map((m) => (
                  <div key={m.memberDid} className="oli-member-row" data-testid="pending-row">
                    <span className="oli-member-info"><span className="oli-member-name">{nameOf(m.memberDid)}</span></span>
                    <button className="oli-btn oli-btn-sm oli-btn-primary" onClick={() => void manage(() => approveMember(selected.circleId!, m.memberDid!, token))} data-testid="approve">Approve</button>
                    <button className="oli-btn oli-btn-sm oli-btn-danger" onClick={() => void manage(() => denyMember(selected.circleId!, m.memberDid!, token))} data-testid="deny">Deny</button>
                  </div>
                ))}
              </div>
            )}

            {manager && (() => {
              const inCircle = new Set(members.map((m) => m.memberDid));
              const candidates = contacts.filter((c) => c.contactDid && !inCircle.has(c.contactDid));
              return candidates.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 8, margin: '4px 0 10px' }} data-testid="add-member">
                  <Choices label="Add one of your contacts" testId="add-member-select" options={candidates.map((c) => ({ value: c.contactDid!, label: contactLabel(c) }))} value={toAdd} onChange={setToAdd} />
                  <button
                    className="oli-btn oli-btn-primary"
                    disabled={!toAdd}
                    onClick={() => {
                      const who = toAdd;
                      setToAdd('');
                      void manage(() => addMember(selected.circleId!, who, token));
                    }}
                    data-testid="add-member-go"
                  >
                    Add
                  </button>
                </div>
              ) : null;
            })()}

            {members.map((m) => {
              const self = m.memberDid === did;
              const target = m.role !== 'owner' && !self;
              return (
                <div key={m.memberDid} className="oli-member-row" data-testid="member-row">
                  <span className="presence-anchor">
                    <span className="oli-member-avatar" style={{ background: avatarColor(nameOf(m.memberDid)) }}>{initials(nameOf(m.memberDid))}</span>
                    {!self && <OnlineDot presence={statuses.get(m.memberDid ?? '')} />}
                  </span>
                  <span className="oli-member-info">
                    <span className="oli-member-name">{nameOf(m.memberDid)}{self ? ' (you)' : ''}</span>
                    {!self && <PresenceText presence={statuses.get(m.memberDid ?? '')} />}
                  </span>
                  <span className="oli-role-pill">{ROLE_LABEL[m.role ?? ''] ?? m.role}</span>
                  {manager && target && (
                    <button
                      className="oli-btn oli-btn-sm member-manage"
                      aria-expanded={openMember === m.memberDid}
                      onClick={() => setOpenMember(openMember === m.memberDid ? null : (m.memberDid ?? null))}
                      data-testid="member-manage"
                    >
                      Manage
                      <Icon name="chevron-down" size={14} />
                    </button>
                  )}
                  {manager && target && (
                    <div className="member-panel" hidden={openMember !== m.memberDid}>
                      {owner && (
                        <div className="member-panel-role">
                          <span className="member-panel-label">Role</span>
                          <Choices
                            compact
                            segmented
                            hideLabel
                            label={`Role of ${nameOf(m.memberDid)}`}
                            testId="role-select"
                            options={ASSIGNABLE_ROLES.map((r) => ({ value: r, label: r }))}
                            value={m.role ?? 'member'}
                            onChange={(v) => void manage(() => setMemberRole(selected.circleId!, m.memberDid!, v as AssignableRole, token))}
                          />
                          <span className="oli-hint">{ROLE_ABOUT[m.role ?? ''] ?? ''}</span>
                        </div>
                      )}
                      <span className="oli-member-actions">
                      {m.role === 'member' && (
                        <button className="oli-btn oli-btn-sm" onClick={() => void manage(() => muteMember(selected.circleId!, m.memberDid!, token))} data-testid="mute-member">Mute</button>
                      )}
                      {m.role === 'restricted' && (
                        <button className="oli-btn oli-btn-sm" onClick={() => void manage(() => unmuteMember(selected.circleId!, m.memberDid!, token))} data-testid="unmute-member">Unmute</button>
                      )}
                      {owner && (
                        <button
                          className="oli-btn oli-btn-sm"
                          onClick={() => {
                            if (window.confirm(`Make ${nameOf(m.memberDid)} the owner? You will become an admin.`)) {
                              void manage(async () => {
                                await transferOwnership(selected.circleId!, m.memberDid!, token);
                                setSelected({ ...selected, myRole: 'admin' });
                              });
                            }
                          }}
                          data-testid="transfer-owner"
                        >
                          Make owner
                        </button>
                      )}
                      <button
                        className="oli-btn oli-btn-sm oli-btn-danger"
                        onClick={() => {
                          if (window.confirm(`Remove ${nameOf(m.memberDid)} from this circle?`)) {
                            void manage(() => removeMember(selected.circleId!, m.memberDid!, token));
                          }
                        }}
                        data-testid="remove-member"
                      >
                        Remove
                      </button>
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
            {members.length === 0 && <p className="oli-hint">No members to show.</p>}
          </div>
        )}

        {dialog === 'edit' && (
          <EditDialog
            circle={selected}
            token={token}
            onClose={() => setDialog(null)}
            onDone={(c) => { setDialog(null); setSelected({ ...selected, ...c }); void loadLists(); }}
          />
        )}
      </div>
    );
  }

  // ── list ─────────────────────────────────────────────────────────────
  const mineIds = new Set(circles.map((c) => c.circleId));
  const toDiscover = discover.filter((c) => !mineIds.has(c.circleId));

  return (
    <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div className="oli-screen-head">
        <h1>Circles</h1>
        <p>Group spaces to talk and share</p>
      </div>

      <div className="oli-circles-list-actions" style={{ padding: '12px 15px 4px' }}>
        <button className="oli-btn oli-btn-primary" onClick={() => setDialog('create')} data-testid="circle-create-open">
          <Icon name="plus" size={14} /> Create
        </button>
        <button className="oli-btn" onClick={() => setDialog('join')} data-testid="circle-join-open">
          <Icon name="link" size={14} /> Join with code
        </button>
      </div>

      {error && <div className="auth-msg error" role="alert" style={{ margin: '4px 15px' }}>{error}</div>}
      {notice && <div className="auth-msg" style={{ margin: '4px 15px' }} data-testid="circle-notice">{notice}</div>}
      {status === 'loading' && <p className="oli-hint" style={{ padding: '0 15px' }}>Loading circles…</p>}

      <div className="oli-circle-scroll" style={{ padding: '8px 15px' }} data-testid="circle-list">
        {status === 'ready' && circles.length === 0 && (
          <div className="oli-circle-empty">
            <h3>No circles yet</h3>
            <p>A circle is a shared space for your family or team. Create one, or join with an invite code or link.</p>
          </div>
        )}
        {circles.length > 0 && <div className="oli-section-title">Your circles · {circles.length}</div>}
        <div className="circle-grid">
          {circles.map((c) => (
            <button key={c.circleId} className="oli-circle-card" onClick={() => void openCircle(c)} data-testid="circle-row">
              <span className="oli-circle-avatar" style={{ background: avatarColor(c.name ?? '') }}>{initials(c.name)}</span>
              <span className="oli-circle-card-body">
                <span className="oli-circle-card-name">{c.name}</span>
                <span className="oli-circle-card-meta">
                  <Icon name={c.visibility === 'public' ? 'globe' : 'lock'} size={11} />
                  {c.myStatus === 'pending' ? 'Waiting for approval' : `${c.memberCount ?? 0} ${c.memberCount === 1 ? 'member' : 'members'}`}
                  {c.myRole && c.myRole !== 'member' && <span className="oli-role-pill">{c.myRole}</span>}
                </span>
              </span>
            </button>
          ))}
        </div>

        {toDiscover.length > 0 && (
          <>
            <div className="oli-section-title" style={{ marginTop: 14 }}>Discover public circles</div>
            <div className="circle-grid">
              {toDiscover.map((c) => (
                <div key={c.circleId} className="oli-circle-card" data-testid="discover-row">
                  <span className="oli-circle-avatar" style={{ background: avatarColor(c.name ?? '') }}>{initials(c.name)}</span>
                  <span className="oli-circle-card-body">
                    <span className="oli-circle-card-name">{c.name}</span>
                    <span className="oli-circle-card-meta"><Icon name="globe" size={11} />Public circle</span>
                  </span>
                  <button className="oli-btn oli-btn-sm" onClick={() => void follow(c)}>Follow</button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {dialog === 'create' && (
        <CreateDialog
          token={token}
          onClose={() => setDialog(null)}
          onDone={async (c) => {
            noteAction(did, 'Create', `Created circle "${c.name}"`, 'Circle', c.circleId ?? '');
            setDialog(null);
            await loadLists();
            void openCircle(c);
          }}
        />
      )}
      {dialog === 'join' && (
        <JoinDialog
          token={token}
          onClose={() => setDialog(null)}
          onDone={async (text) => {
            noteAction(did, 'Join', /approve/.test(text) ? 'Asked to join a circle' : 'Joined a circle', 'Circle');
            setDialog(null);
            setNotice(text);
            await loadLists();
          }}
        />
      )}
    </div>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="oli-modal-overlay" onClick={onClose}>
      <div className="oli-modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="oli-modal-header">
          <h3>{title}</h3>
          <button className="oli-modal-close" onClick={onClose} aria-label="Close"><Icon name="x" size={18} /></button>
        </div>
        <div className="oli-modal-body">{children}</div>
      </div>
    </div>
  );
}

function CreateDialog({ token, onClose, onDone }: { token: string; onClose: () => void; onDone: (c: Circle) => Promise<void> }) {
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<CircleVisibility>('private');
  const [approval, setApproval] = useState(false);
  const [audience, setAudience] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onDone(await createCircle({ name, visibility, joinApprovalRequired: approval, allowAudience: audience }, token));
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Create a circle" onClose={onClose}>
      <div className="oli-field">
        <label className="oli-field-label" htmlFor="circle-name">Circle name</label>
        <input id="circle-name" className="oli-input" value={name} onChange={(e) => setName(e.target.value)} data-testid="circle-name" />
      </div>
      <div className="oli-field">
        <Choices label="Who can find it" testId="circle-visibility" options={VISIBILITY_CHOICES} value={visibility} onChange={(v) => setVisibility(v as CircleVisibility)} />
      </div>
      <label className="oli-check-row">
        <input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} /> Approve new members myself
      </label>
      <label className="oli-check-row">
        <input type="checkbox" checked={audience} onChange={(e) => setAudience(e.target.checked)} data-testid="allow-audience" /> Allow a read-only audience
      </label>
      {error && <div className="auth-msg error" role="alert">{error}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button className="oli-btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="oli-btn oli-btn-primary" onClick={() => void submit()} disabled={busy || !name.trim()} data-testid="circle-create-submit">
          {busy ? 'Creating…' : 'Create'}
        </button>
      </div>
    </Dialog>
  );
}

function EditDialog({ circle, token, onClose, onDone }: { circle: Circle; token: string; onClose: () => void; onDone: (c: Circle) => void }) {
  const [name, setName] = useState(circle.name ?? '');
  const [visibility, setVisibility] = useState<CircleVisibility>((circle.visibility as CircleVisibility) ?? 'private');
  const [approval, setApproval] = useState(!!circle.joinApprovalRequired);
  const [audience, setAudience] = useState(circle.allowAudience !== false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!circle.circleId) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await updateCircle(circle.circleId, { name, visibility, joinApprovalRequired: approval, allowAudience: audience }, token));
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Edit circle" onClose={onClose}>
      <div className="oli-field">
        <label className="oli-field-label" htmlFor="edit-circle-name">Circle name</label>
        <input id="edit-circle-name" className="oli-input" value={name} onChange={(e) => setName(e.target.value)} data-testid="edit-name" />
      </div>
      <div className="oli-field">
        <Choices label="Who can find it" testId="edit-circle-visibility" options={VISIBILITY_CHOICES} value={visibility} onChange={(v) => setVisibility(v as CircleVisibility)} />
      </div>
      <label className="oli-check-row">
        <input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} /> Approve new members myself
      </label>
      <label className="oli-check-row">
        <input type="checkbox" checked={audience} onChange={(e) => setAudience(e.target.checked)} data-testid="allow-audience" /> Allow a read-only audience
      </label>
      {error && <div className="auth-msg error" role="alert">{error}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button className="oli-btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="oli-btn oli-btn-primary" onClick={() => void submit()} disabled={busy || !name.trim()} data-testid="edit-submit">
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Dialog>
  );
}

function JoinDialog({ token, onClose, onDone }: { token: string; onClose: () => void; onDone: (notice: string) => Promise<void> }) {
  const [code, setCode] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await joinCircle(code, token, readOnly);
      await onDone(res.status === 'pending' ? 'Request sent — the owner has to approve it.' : 'You joined the circle.');
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Join with an invite code or link" onClose={onClose}>
      <div className="oli-field">
        <label className="oli-field-label" htmlFor="invite-code-input">Invite code or link</label>
        <input id="invite-code-input" className="oli-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste a code or a link" data-testid="join-code" />
      </div>
      <label className="oli-check-row">
        <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} data-testid="join-audience" /> Join read-only (read and react, no posting)
      </label>
      {error && <div className="auth-msg error" role="alert">{error}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button className="oli-btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="oli-btn oli-btn-primary" onClick={() => void submit()} disabled={busy || !code.trim()} data-testid="join-submit">
          {busy ? 'Joining…' : 'Join'}
        </button>
      </div>
    </Dialog>
  );
}
