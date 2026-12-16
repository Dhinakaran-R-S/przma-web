'use client';

import { avatarColor } from '@/lib/app-shell/avatar-color';
import { useWide } from '@/lib/app-shell/useWide';
import { handleOf, nameFor, useNames } from '@/lib/app-shell/names';
import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from '@/components/app-shell/Icon';
import ConversationView, { type MessageAction } from './ConversationView';
import {
  PAGE_SIZE,
  deleteMessage,
  forwardMessage,
  listThreads,
  loadConversation,
  loadInbox,
  markAllRead,
  markThreadRead,
  mergeMessages,
  muteThread,
  normalizeDid,
  saveMessageToVault,
  sendSummary,
  sendToEach,
  sendDirectFile,
  sendDirectMessage,
  shareContact,
  threadTitle,
  toChronological,
  unmuteThread,
  type Activity,
  type Thread,
} from '@/lib/backend/chat';
import { deleteCircleMessage, joinCircle, loadCircleMessages, sendCircleFile, sendCircleMessage } from '@/lib/backend/circles';
import PickRecipients from './PickRecipients';
import type { CardActions } from './MessageCard';
import { labelName } from '@/lib/backend/contact-labels';
import { downloadAttachment, fetchAttachment } from '@/lib/backend/attachments';
import { useBackendSubscription } from '@/lib/backend/useBackendSubscription';
import { useFallbackPoll } from '@/lib/backend/useFallbackPoll';
import {
  reactToMessage,
  setChatPinned,
  setDirectTyping,
  setKeepHistory,
  setMessagePinned,
} from '@/lib/backend/chat-extra';
import type { ChatEvent } from '@/lib/backend/chat-channel';
import { refreshPresenceNow, usePresence } from '@/lib/app-shell/usePresence';
import { addContact, contactLabel, labelsOf, listContacts, shortDid, type Contact } from '@/lib/backend/people';
import { OnlineDot, PRESENCE_RULE, PresenceText, isOnline } from './Presence';
import '@/components/commons/commons.css'; // the filter chips
import { applyReaction, applyReceipt, refreshFrom } from '@/lib/backend/message-state';
import { unreadChanged } from '@/lib/backend/unread-events';
import { useChatLive } from '@/lib/app-shell/ChatLiveContext';
import { isTabVisible, setActiveThread } from '@/lib/backend/active-chat';
import { noteAction, personName } from '@/lib/note-action';

/** The conversation being read: either an existing thread or a brand-new DM. */
interface Open {
  threadKey: string;
  kind: 'dm' | 'circle' | 'system';
  peerDid?: string;
  circleId?: string;
  title: string;
  muted?: boolean;
}

function toOpen(t: Thread): Open {
  const kind = (t.kind as Open['kind']) ?? 'dm';
  return {
    threadKey: t.threadKey ?? '',
    kind,
    peerDid: t.peerDid ?? undefined,
    circleId: t.circleId ?? undefined,
    title: threadTitle(t),
    muted: !!t.muted,
  };
}

/** What can be part of a direct chat. */
const CHAT_CATEGORIES = ['message', 'file', 'contact_card', 'circle_invite'];

/**
 * Does this pushed item belong to the open chat? The thread key is not enough: a chat opened
 * from People or by typing a name has none until the first message passes through it.
 */
function belongsTo(open: Open, a: Activity): boolean {
  if (open.threadKey && a.threadKey === open.threadKey) return true;
  if (open.kind === 'circle') return !!open.circleId && a.circleId === open.circleId;
  if (open.kind === 'dm') {
    return !!open.peerDid && a.actorDid === open.peerDid && !a.circleId && CHAT_CATEGORIES.includes(a.category ?? '');
  }
  return false;
}

const sameChat = (a: Open | null, b: Open) => !!a && a.kind === b.kind && a.peerDid === b.peerDid && a.circleId === b.circleId && a.title === b.title;

async function fetchPage(open: Open, token: string, before?: string): Promise<Activity[]> {
  if (open.kind === 'circle' && open.circleId) return loadCircleMessages(open.circleId, token, { before });
  if (open.kind === 'system') return loadInbox(open.threadKey, token, { before });
  if (open.peerDid) return loadConversation(open.peerDid, token, { before });
  return [];
}

export default function ChatContainer({
  did,
  token,
  startWith,
  head,
  onOpenCircle,
}: {
  did: string;
  token: string;
  startWith?: string;
  /** Replaces the heading above the chat list (the Chats section puts its tabs there). */
  head?: React.ReactNode;
  /** Opens the circle's own screen (members, roles, invite code). */
  onOpenCircle?: (circleId: string) => void;
}) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [messages, setMessages] = useState<Activity[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [newPeer, setNewPeer] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  /** Which chats the list shows. Notifications are not chats: they have their own screen. */
  const [kindFilter, setKindFilter] = useState<'all' | 'people' | 'circles' | 'unread'>('all');
  /** In an open chat: everything, only what I received (the backend's inbox), or only what I sent (its outbox). */
  const [side, setSide] = useState<'all' | 'received' | 'sent'>('all');
  const openRef = useRef<Open | null>(null);
  openRef.current = open;
  const chat = useChatLive();
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [typing, setTyping] = useState(false);
  const typingSent = useRef(false);
  const wide = useWide();
  const [forwarding, setForwarding] = useState<{ threadKey: string; id: string } | null>(null);
  const [sharingContact, setSharingContact] = useState(false);
  /** Shows only chats with people I labelled so; the backend does the choosing (`threads(label:)`). */
  const [threadLabel, setThreadLabel] = useState('');
  const [labelled, setLabelled] = useState<{ label: string; keys: Set<string> } | null>(null);
  useEffect(() => {
    if (!threadLabel) return;
    let current = true;
    void listThreads(token, threadLabel)
      .then((rows) => current && setLabelled({ label: threadLabel, keys: new Set(rows.map((t) => t.threadKey ?? '')) }))
      .catch((err) => current && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      current = false;
    };
    // `threads` is here so that a new message keeps the filtered list up to date.
  }, [threadLabel, threads, token]);

  /** The chat-list row of the open chat: its pins and its history switch live there. */
  const row = open?.threadKey ? threads.find((t) => t.threadKey === open.threadKey) : undefined;
  const pinnedIds = new Set((row?.pinnedMsgIds ?? []).filter((id): id is string => !!id));

  /** Marks read. In a direct chat the channel also gives the sender their blue ticks. */
  async function markRead(target: Open, threadKey: string) {
    const live = chatRef.current;
    if (target.kind === 'dm' && target.peerDid && live?.ready) {
      try {
        await live.push('read', { peer_did: target.peerDid });
        unreadChanged();
        return;
      } catch (err) {
        console.warn('read receipt not sent:', err);
      }
    }
    await markThreadRead(threadKey, token);
  }

  const refreshThreads = useCallback(async () => {
    try {
      setThreads(await listThreads(token));
      setStatus('ready');
      setError(null);
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [token]);

  useEffect(() => {
    void refreshThreads();
  }, [refreshThreads]);

  // Opened from a link (e.g. "Message" on the People page): go straight to that person.
  const startedFor = useRef<string | null>(null);
  useEffect(() => {
    const peerDid = startWith ? normalizeDid(startWith) : null;
    if (!peerDid || startedFor.current === peerDid) return;
    startedFor.current = peerDid;
    void openThread({ threadKey: '', kind: 'dm', peerDid, title: peerDid.replace(/^did:przma:/, '') });
    // openThread only uses stable state setters and `token`; running once per link is intended.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startWith]);

  async function openThread(target: Open) {
    setSide('all');
    setOpen(target);
    setNotice(null);
    setMessages([]);
    setHasMore(false);
    setError(null);
    try {
      const page = await fetchPage(target, token);
      setMessages(toChronological(page));
      setHasMore(page.length >= PAGE_SIZE);
      if (target.threadKey) {
        await markRead(target, target.threadKey);
        void refreshThreads();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function loadEarlier() {
    if (!open || messages.length === 0) return;
    setLoadingMore(true);
    try {
      const page = await fetchPage(open, token, messages[0].id ?? undefined);
      setMessages((cur) => mergeMessages(cur, page));
      setHasMore(page.length >= PAGE_SIZE);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMore(false);
    }
  }

  /** A message shows in the chat the moment it is sent ("sending"); the backend's copy takes its place when it answers. */
  async function send(text: string) {
    if (!open) return;
    const pending = {
      id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      threadKey: open.threadKey || undefined,
      direction: 'out',
      actorDid: did,
      category: 'message',
      content: text,
      status: 'sending',
      sentAt: Date.now() * 1000,
      reactions: [],
    } as Activity;
    setMessages((cur) => mergeMessages(cur, [pending]));
    try {
      const sent =
        open.kind === 'circle' && open.circleId
          ? await sendCircleMessage(open.circleId, text, token)
          : open.peerDid
            ? await sendDirectMessage(open.peerDid, text, token)
            : null;
      setMessages((cur) => cur.filter((m) => m.id !== pending.id));
      afterSend(sent);
    } catch (err) {
      setMessages((cur) => cur.filter((m) => m.id !== pending.id));
      throw err;
    }
    noteSent('a message');
  }

  async function attach(file: File) {
    if (!open) return;
    const sent =
      open.kind === 'circle' && open.circleId
        ? await sendCircleFile(open.circleId, file, token)
        : open.peerDid
          ? await sendDirectFile(open.peerDid, file, token)
          : null;
    afterSend(sent);
    noteSent('a file'); // never the file's name or the message text
  }

  async function sendVoice(file: File, durationMs: number) {
    if (!open) return;
    const sent =
      open.kind === 'circle' && open.circleId
        ? await sendCircleFile(open.circleId, file, token, { durationMs })
        : open.peerDid
          ? await sendDirectFile(open.peerDid, file, token, '', { durationMs })
          : null;
    afterSend(sent);
    noteSent('a file');
  }

  async function fetchFile(m: Activity): Promise<Blob> {
    const threadKey = m.threadKey ?? open?.threadKey;
    if (!threadKey || !m.id) throw new Error('this file cannot be opened');
    return fetchAttachment(threadKey, m.id, token);
  }

  function noteSent(what: 'a message' | 'a file') {
    if (!open) return;
    const where = open.kind === 'circle' ? `in circle "${open.title}"` : `to ${personName(open.peerDid)}`;
    noteAction(did, 'Send', `Sent ${what} ${where}`, 'Message');
  }

  /** Shows a message that was just sent, and learns the thread key from the first one. */
  function afterSend(sent: Activity | null) {
    if (!open) return;
    if (!sent) throw new Error('this conversation cannot be written to');
    stopTyping();
    setMessages((cur) => mergeMessages(cur, [sent]));
    if (!open.threadKey && sent.threadKey) {
      setOpen((cur) => (cur ? { ...cur, threadKey: sent.threadKey! } : cur));
      refreshPresenceNow(); // a first message is what lets the two people see each other online
    }
    void refreshThreads();
  }

  function actionsFor(m: Activity): MessageAction[] {
    if (!open || !m.id) return [];
    const id = m.id;
    const threadKey = m.threadKey ?? open.threadKey;
    const remove = (forEveryone: boolean) => async () => {
      if (open.kind === 'circle' && open.circleId) await deleteCircleMessage(open.circleId, id, token);
      else await deleteMessage(threadKey, id, token, forEveryone);
      setMessages((cur) => cur.filter((x) => x.id !== id));
    };
    const list: MessageAction[] = [];
    if (threadKey && open.kind !== 'system' && !id.startsWith('pending-')) {
      list.push({ key: 'forward', label: 'Forward', run: async () => setForwarding({ threadKey, id }) });
    }
    if (open.kind === 'circle') {
      list.push({ key: 'delete', label: 'Delete', danger: true, run: remove(true) });
    } else if (threadKey) {
      if (open.kind === 'dm') {
        const isPinned = pinnedIds.has(id);
        list.push({
          key: isPinned ? 'unpin' : 'pin',
          label: isPinned ? 'Unpin' : 'Pin',
          run: async () => {
            await setMessagePinned(threadKey, id, !isPinned, token);
            await refreshThreads();
          },
        });
      }
      list.push({ key: 'delete', label: 'Delete', danger: true, run: remove(false) });
      if (m.direction === 'out') list.push({ key: 'delete-all', label: 'Delete for everyone', danger: true, run: remove(true) });
    }
    if (m.objectCas && threadKey) {
      list.push({
        key: 'download',
        label: 'Download',
        run: () => downloadAttachment(threadKey, id, m.objectName, token),
      });
      list.push({
        key: 'save',
        label: 'Save file',
        run: async () => {
          await saveMessageToVault(threadKey, id, token);
          setNotice('Saved to your vault.');
        },
      });
    }
    return list;
  }

  const cards: CardActions = {
    addContact: async (who) => void (await addContact(who, token)),
    message: (who) => chatWith(who),
    join: async (code) => {
      const res = await joinCircle(code, token);
      void refreshThreads();
      return res.status ?? 'active';
    },
    openCircle: onOpenCircle,
  };

  async function toggleMute() {
    if (!open?.threadKey) return;
    const was = !!open.muted;
    setOpen({ ...open, muted: !was }); // the button changes now
    try {
      if (was) await unmuteThread(open.threadKey, token);
      else await muteThread(open.threadKey, token);
      void refreshThreads();
    } catch (err) {
      setOpen((cur) => (cur ? { ...cur, muted: was } : cur));
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function react(m: Activity, emoji: string | null) {
    const threadKey = m.threadKey ?? open?.threadKey;
    if (!threadKey || !m.id) return;
    const before = messagesRef.current;
    setMessages((cur) => applyReaction(cur, m.id!, did, emoji)); // now
    try {
      await reactToMessage(threadKey, m.id, emoji, token);
    } catch (err) {
      setMessages(before);
      throw err;
    }
  }

  async function togglePinChat() {
    if (!open?.threadKey) return;
    const key = open.threadKey;
    const want = !row?.pinned;
    setThreads((cur) => cur.map((t) => (t.threadKey === key ? { ...t, pinned: want } : t))); // the button changes now
    try {
      await setChatPinned(key, want, token);
      void refreshThreads();
    } catch (err) {
      setThreads((cur) => cur.map((t) => (t.threadKey === key ? { ...t, pinned: !want } : t)));
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function toggleHistory() {
    if (!open?.threadKey) return;
    const keep = row?.keepHistory === false;
    const warning =
      'Stop saving this chat? New messages are removed from the server once your devices have them, and this browser keeps no copy: after you leave the chat you cannot see them again. Messages already saved stay. The other person decides for their own copy.';
    if (!keep && !window.confirm(warning)) return;
    try {
      await setKeepHistory(open.threadKey, keep, token);
      await refreshThreads();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  /** "typing…" goes over the channel when it is up, and over GraphQL when it is not. */
  function tellTyping(isTyping: boolean) {
    const peer = openRef.current?.kind === 'dm' ? openRef.current.peerDid : undefined;
    if (!peer) return;
    typingSent.current = isTyping;
    const live = chatRef.current;
    const send = live?.ready ? live.push('typing', { to_did: peer, typing: isTyping }) : setDirectTyping(peer, isTyping, token);
    // Refused when the other person does not know me yet: nothing to show for that.
    void send.catch(() => undefined);
  }

  function stopTyping() {
    if (typingSent.current) tellTyping(false);
  }

  async function readAll() {
    // Reading is what lets a history-off message leave the server for good.
    const unsaved = threads.filter((t) => t.keepHistory === false && (t.unreadCount ?? 0) > 0).map(threadTitle);
    if (unsaved.length && !window.confirm(`${unsaved.join(', ')}: history is off, so unread messages there will be lost without being shown. Mark all read anyway?`)) {
      return;
    }
    try {
      await markAllRead(token);
      await refreshThreads();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function startConversation(e: React.FormEvent) {
    e.preventDefault();
    const peerDid = normalizeDid(newPeer);
    if (!peerDid) {
      setError('Enter a username or a full DID (letters, numbers, . _ - only).');
      return;
    }
    setNewPeer('');
    chatWith(peerDid);
  }

  const messagesRef = useRef<Activity[]>([]);
  messagesRef.current = messages;

  /** Puts items into the open chat; anything new from the other side is marked read. */
  function receive(chat: Open, items: Activity[]) {
    const fresh = items.filter((a) => !messagesRef.current.some((m) => m.id === a.id));
    setMessages((cur) => mergeMessages(cur, items));
    const threadKey = chat.threadKey || items.find((a) => a.threadKey)?.threadKey || '';
    if (!threadKey) return;
    if (!chat.threadKey) setOpen((cur) => (cur && sameChat(cur, chat) ? { ...cur, threadKey } : cur));
    if (fresh.some((a) => a.direction !== 'out') && isTabVisible()) {
      void markRead(chat, threadKey)
        .then(() => refreshThreads())
        .catch(() => undefined);
    }
  }

  // The open conversation is the one being read (while this tab is in front): its messages never count as unread.
  useEffect(() => {
    setActiveThread(open?.threadKey || null);
    return () => setActiveThread(null);
  }, [open?.threadKey]);

  // Messages that came while the tab was in the background are read when it comes back to the front.
  useEffect(() => {
    const back = () => {
      const chat = openRef.current;
      if (document.visibilityState !== 'visible' || !chat?.threadKey) return;
      void markRead(chat, chat.threadKey)
        .then(() => refreshThreads())
        .catch(() => undefined);
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
    // markRead and refreshThreads only use refs and stable values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Fetches what a push may not have delivered: after (re)connecting, and while not live. */
  async function catchUp() {
    void refreshThreads();
    const chat = openRef.current;
    if (!chat) return;
    try {
      const page = await fetchPage(chat, token);
      if (sameChat(openRef.current, chat)) {
        // Ticks and reactions may have changed on messages already on screen.
        setMessages((cur) => refreshFrom(cur, page));
        receive(chat, page);
      }
    } catch (err) {
      console.warn('chat catch-up failed:', err);
    }
  }

  // Live: a new message anywhere refreshes the list; one for the open chat is shown at once.
  const live = useBackendSubscription(
    'notificationReceived',
    {},
    (activity) => {
      void refreshThreads();
      const current = openRef.current;
      if (current && belongsTo(current, activity)) receive(current, [activity]);
    },
    token,
    true,
    () => void catchUp()
  );
  const offline = useFallbackPoll(live, !!open, () => void catchUp());

  // What only the chat channel carries.
  const onChatRef = useRef<(event: ChatEvent) => void>(() => {});
  onChatRef.current = (event) => {
    const current = openRef.current;
    if (!current) return;
    const peer = current.kind === 'dm' ? current.peerDid : undefined;
    const here = (threadKey: string | null | undefined) => !!current.threadKey && threadKey === current.threadKey;
    switch (event.type) {
      case 'message':
        if (event.message.actorDid === peer) setTyping(false);
        // Incoming ones also arrive through the subscription above; whichever comes first shows the message
        // (the other is recognised by its id). The channel is already open, so this is the fastest way in.
        if (event.message.direction === 'out' ? here(event.message.threadKey) : belongsTo(current, event.message)) receive(current, [event.message]);
        break;
      case 'receipt':
        if (event.byDid === peer || here(event.threadKey)) setMessages((cur) => applyReceipt(cur, event.status, event.upToId));
        break;
      case 'typing':
        if (event.fromDid === peer) setTyping(event.typing);
        break;
      case 'reaction':
        setMessages((cur) => applyReaction(cur, event.id, event.did, event.emoji, event.at));
        break;
      case 'pin':
        void refreshThreads();
        break;
      case 'ready':
        void catchUp();
        break;
    }
  };
  const subscribeToChat = chat?.subscribe;
  useEffect(() => subscribeToChat?.((event) => onChatRef.current(event)), [subscribeToChat]);

  useEffect(() => {
    let current = true;
    void listContacts(token)
      .then((list) => current && setContacts(list))
      .catch(() => undefined); // the chat list works without them
    return () => {
      current = false;
    };
  }, [token]);

  // Online / last seen: the people I chat with, my contacts, and whoever is on screen.
  const peerDid = open?.kind === 'dm' ? open.peerDid : undefined;
  const known = new Map<string, string>(); // did → name
  for (const t of threads) if (t.kind === 'dm' && t.peerDid) known.set(t.peerDid, t.title && t.title !== t.peerDid ? t.title : shortDid(t.peerDid));
  for (const c of contacts) if (c.contactDid) known.set(c.contactDid, contactLabel(c));
  known.delete(did);
  const statuses = usePresence([...known.keys(), peerDid], token);
  const presence = peerDid ? statuses.get(peerDid) : undefined;
  useNames([...known.keys(), peerDid, ...messages.map((m) => m.actorDid)], token);
  /** A person's name where we know it, otherwise what the backend called the chat. Never an identifier. */
  const titleFor = (who: string | undefined | null, fallback: string) => (who && nameFor(who) !== handleOf(who) ? nameFor(who) : fallback.replace(/^did:przma:/, ''));
  const online = [...known].filter(([who]) => isOnline(statuses.get(who))).sort((a, b) => a[1].localeCompare(b[1]));

  function chatWith(who: string) {
    const existing = threads.find((t) => t.peerDid === who);
    void openThread(existing ? toOpen(existing) : { threadKey: '', kind: 'dm', peerDid: who, title: shortDid(who) });
  }

  useEffect(() => {
    setTyping(false);
    typingSent.current = false;
  }, [peerDid]);

  // "typing…" fades on its own in case the "stopped" never arrives.
  useEffect(() => {
    if (!typing) return;
    const timer = setTimeout(() => setTyping(false), 5000);
    return () => clearTimeout(timer);
  }, [typing]);

  // ── conversation view ────────────────────────────────────────────────
  const conversation = open ? (
      <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div className="oli-detail-header" style={{ padding: '8px 15px' }}>
          <button className="oli-btn-icon" onClick={() => { setOpen(null); setError(null); void refreshThreads(); }} aria-label="Back to chats" data-testid="chat-back">
            <Icon name="arrow-left" size={18} />
          </button>
          <span className="oli-detail-avatar" aria-hidden="true" style={{ background: avatarColor(titleFor(open.kind === 'dm' ? open.peerDid : null, open.title)) }}>
            {titleFor(open.kind === 'dm' ? open.peerDid : null, open.title).slice(0, 2).toUpperCase()}
          </span>
          <div className="oli-detail-who">
            <h2 className="oli-detail-title" style={{ margin: 0 }}>{titleFor(open.kind === 'dm' ? open.peerDid : null, open.title)}</h2>
            <PresenceText presence={presence} testId="presence" />
          </div>
          {open.kind === 'circle' && open.circleId && onOpenCircle && (
            <button className="oli-btn oli-btn-sm" onClick={() => onOpenCircle(open.circleId!)} data-testid="chat-circle-details">
              Circle details
            </button>
          )}
          {open.threadKey && open.kind !== 'system' && (
            <button className="oli-btn oli-btn-sm" onClick={() => void togglePinChat()} data-testid="chat-pin">
              {row?.pinned ? 'Unpin chat' : 'Pin chat'}
            </button>
          )}
          {open.kind === 'dm' && open.peerDid && (
            <button className="oli-btn oli-btn-sm" onClick={() => setSharingContact(true)} data-testid="chat-share-contact">
              Share contact
            </button>
          )}
          {open.threadKey && open.kind === 'dm' && (
            <button className="oli-btn oli-btn-sm" onClick={() => void toggleHistory()} data-testid="chat-history">
              {row?.keepHistory === false ? 'History off' : 'History on'}
            </button>
          )}
          {open.threadKey && open.kind !== 'system' && (
            <button className="oli-btn oli-btn-sm" onClick={() => void toggleMute()} data-testid="chat-mute">
              <Icon name="mute" size={14} /> {open.muted ? 'Unmute' : 'Mute'}
            </button>
          )}
        </div>
        {error && <div className="auth-msg error" role="alert" style={{ margin: '0 15px' }}>{error}</div>}
        {notice && <div className="auth-msg" role="status" style={{ margin: '0 15px' }} data-testid="chat-notice">{notice}</div>}
        {offline && (
          <p className="oli-hint" data-testid="live-offline" style={{ margin: '0 15px' }}>
            Live connection is down. Checking for new messages every few seconds.
          </p>
        )}
        {row?.keepHistory === false && (
          <p className="oli-hint" data-testid="history-off" style={{ margin: '0 15px' }}>
            This chat is not being saved. New messages disappear once you leave it.
          </p>
        )}
        <div className="oli-chat-toggle" style={{ margin: '4px 15px 0', padding: 4, alignSelf: 'flex-start' }} role="group" aria-label="Show">
          {(['all', 'received', 'sent'] as const).map((s) => (
            <button key={s} type="button" className={side === s ? 'active' : ''} aria-pressed={side === s} onClick={() => setSide(s)} data-testid={`side-${s}`}>
              {s === 'all' ? 'All' : s === 'received' ? 'Received' : 'Sent'}
            </button>
          ))}
        </div>
        <div className="oli-chat-body">
          <ConversationView
            key={`${open.kind}:${open.peerDid ?? open.circleId ?? open.title}`}
            messages={side === 'all' ? messages : messages.filter((m) => (side === 'sent' ? m.direction === 'out' : m.direction !== 'out'))}
            myDid={did}
            onSend={send}
            canSend={open.kind !== 'system'}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadEarlier}
            messageActions={actionsFor}
            onAttach={open.kind !== 'system' ? attach : undefined}
            onVoice={open.kind !== 'system' ? sendVoice : undefined}
            onFetchFile={fetchFile}
            cardActions={cards}
            ticks={open.kind === 'dm'}
            pinnedIds={pinnedIds}
            onReact={open.kind !== 'system' ? react : undefined}
            onTyping={open.kind === 'dm' ? () => tellTyping(true) : undefined}
            typingText={typing ? `${titleFor(open.peerDid, open.title)} is typing…` : null}
          />
        </div>
        {forwarding && (
          <PickRecipients
            title="Forward to"
            confirmLabel="Forward"
            token={token}
            multiple
            exclude={[did]}
            onConfirm={async ({ dids, circleIds }) => {
              const { done, failed } = await sendToEach([...dids, ...circleIds.map((c) => `c:${c}`)], (t) =>
                forwardMessage(forwarding.threadKey, forwarding.id, t.startsWith('c:') ? { circleId: t.slice(2) } : { toDid: t }, token)
              );
              const here = openRef.current;
              const mine = done.filter((s) => here?.threadKey && s.threadKey === here.threadKey);
              if (mine.length) setMessages((cur) => mergeMessages(cur, mine));
              setNotice(failed.length < dids.length + circleIds.length ? `Forwarded to ${done.length}.` : null);
              void refreshThreads();
              const named = (t: string) => (t.startsWith('c:') ? 'a circle' : nameFor(t));
              return sendSummary('Forwarded', done.length, failed, named) ?? undefined;
            }}
            onClose={() => setForwarding(null)}
          />
        )}
        {sharingContact && open.peerDid && (
          <PickRecipients
            title={`Share a contact with ${titleFor(open.peerDid, open.title)}`}
            confirmLabel="Share"
            peopleLabel="Which contacts?"
            token={token}
            multiple
            circles={false}
            exclude={[did, open.peerDid]}
            onConfirm={async ({ dids }) => {
              const { done, failed } = await sendToEach(dids, (c) => shareContact(open.peerDid!, c, token));
              for (const sent of done) afterSend(sent);
              return sendSummary('Shared', done.length, failed, nameFor) ?? undefined;
            }}
            onClose={() => setSharingContact(false)}
          />
        )}
      </div>
  ) : null;
  // A narrow screen shows one at a time; a wide one shows the list with the conversation beside it.
  if (conversation && !wide) return conversation;

  // ── chat list ────────────────────────────────────────────────────────
  // Conversations only: the backend keeps notices in a hidden "system" thread, which is shown on Notifications.
  const chats = threads.filter((t) => t.kind !== 'system');
  const unreadPeople = chats.filter((t) => t.kind !== 'circle').reduce((n, t) => n + (t.unreadCount ?? 0), 0);
  const unreadCircles = chats.filter((t) => t.kind === 'circle').reduce((n, t) => n + (t.unreadCount ?? 0), 0);
  const anyUnread = chats.some((t) => (t.unreadCount ?? 0) > 0);
  const listed = chats.filter((t) => !threadLabel || (labelled?.label === threadLabel && labelled.keys.has(t.threadKey ?? ''))).filter(
    (t) => kindFilter === 'all' || (kindFilter === 'people' ? t.kind !== 'circle' : kindFilter === 'circles' ? t.kind === 'circle' : (t.unreadCount ?? 0) > 0)
  );

  const list = (
    <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {head ?? (
        <div className="oli-screen-head">
          <h1>Chats</h1>
          <p>Messages with people and circles</p>
        </div>
      )}

      <form onSubmit={startConversation} style={{ display: 'flex', gap: 8, padding: '12px 15px 4px' }}>
        <input
          className="oli-input"
          style={{ flex: 1 }}
          value={newPeer}
          onChange={(e) => setNewPeer(e.target.value)}
          placeholder="Start a chat: type a username"
          aria-label="Start a chat with"
          data-testid="new-chat-peer"
        />
        <button className="oli-btn oli-btn-primary" type="submit" data-testid="new-chat-go" disabled={!newPeer.trim()}>
          <Icon name="plus" size={14} /> Chat
        </button>
      </form>

      {known.size > 0 && (
        <div className="online-strip" data-testid="online-strip">
          <div className="oli-section-title">Online now ({online.length})</div>
          {online.length === 0 ? (
            <p className="oli-hint">Nobody you can see is online. {PRESENCE_RULE}</p>
          ) : (
            <div className="online-strip-people">
              {online.map(([who, name]) => (
                <button key={who} type="button" className="online-person" onClick={() => chatWith(who)} title={`Chat with ${name}`} data-testid="online-person">
                  <span className="presence-anchor">
                    <span className="oli-circle-avatar" style={{ background: avatarColor(name) }}>{name.slice(0, 2).toUpperCase()}</span>
                    <OnlineDot presence={statuses.get(who)} />
                  </span>
                  <span className="online-person-name">{name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="commons-kinds" role="group" aria-label="Show" style={{ padding: '4px 15px 0' }} data-testid="chat-filters">
        {([['all', 'All'], ['people', 'People'], ['circles', 'Circles'], ['unread', 'Unread']] as const).map(([id, label]) => (
          <button key={id} type="button" className={`commons-kind${kindFilter === id ? ' active' : ''}`} aria-pressed={kindFilter === id} onClick={() => setKindFilter(id)} data-testid={`chat-filter-${id}`}>
            {label}
            {id === 'circles' && unreadCircles > 0 ? ` (${unreadCircles})` : id === 'people' && unreadPeople > 0 ? ` (${unreadPeople})` : ''}
          </button>
        ))}
      </div>

      {(contacts.length > 0 || threadLabel || anyUnread) && (
        <div className="chat-narrow">
          {(contacts.length > 0 || threadLabel) && (
        <div className="commons-kinds" role="group" aria-label="Chats with people labelled" data-testid="chat-labels">
          {['', ...new Set(['family', 'friend', ...contacts.flatMap((c) => labelsOf(c))])].map((l) => (
            <button key={l || 'any'} type="button" className={`commons-kind${threadLabel === l ? ' active' : ''}`} aria-pressed={threadLabel === l} onClick={() => setThreadLabel(l)} data-testid={`chat-label-${l || 'any'}`}>
              {l ? labelName(l) : 'Anyone'}
            </button>
          ))}
        </div>
          )}
          {anyUnread && <button type="button" className="chat-read-all" onClick={() => void readAll()} data-testid="mark-all-read">Mark all read</button>}
        </div>
      )}

      {error && <div className="auth-msg error" role="alert" style={{ margin: '4px 15px' }}>{error}</div>}
      {status === 'loading' && <p className="oli-hint" style={{ padding: '0 15px' }}>Loading chats…</p>}

      <div className="oli-circle-scroll" style={{ padding: '8px 15px' }} data-testid="thread-list">
        {status === 'ready' && chats.length === 0 && (
          <div className="oli-circle-empty">
            <h3>No conversations yet</h3>
            <p>Say hello to someone: type their username above, or look them up by name.</p>
            <a className="oli-btn oli-btn-primary" href="/chat?view=contacts&tab=find">Find people</a>
          </div>
        )}
        {status === 'ready' && chats.length > 0 && listed.length === 0 && (
          <div className="oli-circle-empty" data-testid="chat-filter-empty">
            <h3>{threadLabel && kindFilter === 'all' ? `No chats with people labelled ${labelName(threadLabel)}` : kindFilter === 'unread' ? 'Nothing unread' : kindFilter === 'circles' ? 'No circle chats' : 'No chats with people'}</h3>
          </div>
        )}
        {listed.map((t) => (
          <button
            key={t.threadKey}
            className={`oli-circle-card${open && open.threadKey === t.threadKey ? ' current' : ''}`}
            onClick={() => void openThread(toOpen(t))}
            data-testid="thread-row"
          >
            <span className="presence-anchor">
              <span className="oli-circle-avatar" style={{ background: avatarColor(titleFor(t.kind === 'dm' ? t.peerDid : null, threadTitle(t))) }}>{titleFor(t.kind === 'dm' ? t.peerDid : null, threadTitle(t)).slice(0, 2).toUpperCase()}</span>
              {t.kind === 'dm' && t.peerDid && <OnlineDot presence={statuses.get(t.peerDid)} />}
            </span>
            <span className="oli-circle-card-body">
              <span className="oli-circle-card-name">
                {titleFor(t.kind === 'dm' ? t.peerDid : null, threadTitle(t))}
                {t.kind === 'circle' && <span className="oli-role-pill" data-testid="circle-tag">Circle</span>}
                {t.pinned && <span className="oli-role-pill" data-testid="pinned-chat">Pinned</span>}
              </span>
              <span className="oli-circle-card-meta">{t.lastPreview ?? ''}</span>
            </span>
            {(t.unreadCount ?? 0) > 0 && <span className="oli-side-badge" data-testid="unread">{t.unreadCount}</span>}
          </button>
        ))}
      </div>
    </div>
  );

  if (!wide) return list;
  return (
    <div className="chat-split" data-testid="chat-split">
      <aside className="chat-split-list" aria-label="Conversations">{list}</aside>
      <section className="chat-split-open" aria-label="Open conversation">
        {conversation ?? (
          <div className="chat-split-empty">
            <Icon name="comments" size={34} />
            <h2>Pick up where you left off</h2>
            <p>Choose a conversation, or start one with a username.</p>
          </div>
        )}
      </section>
    </div>
  );
}
