'use client';

import { avatarColor } from '@/lib/app-shell/avatar-color';
import { nameFor, useNames } from '@/lib/app-shell/names';
import { QUICK_LABELS, labelName, withStarterLabels } from '@/lib/backend/contact-labels';
import ContactsTransfer from './ContactsTransfer';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addContact,
  addContactByNickname,
  addContactFromFollower,
  approveFollowRequest,
  cancelFollowRequest,
  contactLabel,
  createContactType,
  denyFollowRequest,
  dismissSuggestion,
  followUser,
  listContactTypes,
  listContacts,
  listFollowRequests,
  listFollowers,
  listFollowing,
  listSentFollowRequests,
  listSuggestions,
  labelsOf,
  removeContact,
  removeFollower,
  searchUsers,
  setContactLabels,
  shortDid,
  unfollowUser,
  type Contact,
  type ContactType,
  type Follower,
  type Following,
  type FoundUser,
} from '@/lib/backend/people';
import { BackendError } from '@/lib/backend/gql';
import { listThreads, type Thread } from '@/lib/backend/chat';
import { usePresence } from '@/lib/app-shell/usePresence';
import { OnlineDot, PRESENCE_RULE, PresenceText, isOnline } from '@/components/chat/Presence';
import Choices from '@/components/app-shell/Choices';

type Tab = 'contacts' | 'following' | 'followers' | 'requests' | 'find';
const TABS: Tab[] = ['contacts', 'following', 'followers', 'requests', 'find'];
const SEARCH_PAGE = 20;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface PeopleContainerProps {
  did: string;
  token: string;
  /** Opens a conversation with someone (the page routes to /chat?with=…). */
  onMessage: (did: string) => void;
  /** Replaces the heading (the Chats section puts its tabs there). */
  head?: React.ReactNode;
  /** Which tab to open first (from a link such as /chat?view=contacts&tab=requests). */
  initialTab?: string | null;
}

export default function PeopleContainer({ did, token, onMessage, head, initialTab }: PeopleContainerProps) {
  const [tab, setTab] = useState<Tab>(TABS.find((t) => t === initialTab) ?? 'contacts');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [types, setTypes] = useState<ContactType[]>([]);
  const [suggestions, setSuggestions] = useState<Follower[]>([]);
  const [following, setFollowing] = useState<Following[]>([]);
  const [followers, setFollowers] = useState<Follower[]>([]);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [requests, setRequests] = useState<Follower[]>([]); // people waiting for my answer
  const [sent, setSent] = useState<Following[]>([]); // my requests, not answered yet
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FoundUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [moreResults, setMoreResults] = useState(false);
  const [newGroup, setNewGroup] = useState('');
  const [labelFilter, setLabelFilter] = useState('');
  const [byNickname, setByNickname] = useState('');
  const [transferOpen, setTransferOpen] = useState(false);
  const [labelling, setLabelling] = useState<string | null>(null); // the contact whose labels are being ticked
  const starterChecked = useRef(false);

  const load = useCallback(async () => {
    // Each list loads on its own, so one refused call doesn't blank the rest.
    const [c, t, s, g, f, chats, rq, sq] = await Promise.allSettled([
      listContacts(token),
      listContactTypes(token),
      listSuggestions(token),
      listFollowing(token),
      listFollowers(token),
      listThreads(token),
      listFollowRequests(token),
      listSentFollowRequests(token),
    ]);
    if (rq.status === 'fulfilled') setRequests(rq.value);
    if (sq.status === 'fulfilled') setSent(sq.value);
    // Only a convenience list: if the chats cannot be read, the tab simply has no such section.
    if (chats.status === 'fulfilled') setThreads(chats.value);
    if (c.status === 'fulfilled') setContacts(c.value);
    if (t.status === 'fulfilled') {
      setTypes(t.value);
      // Favourite and Business are made for the person once, so they can be picked and used as filters at once.
      if (!starterChecked.current) {
        starterChecked.current = true;
        void withStarterLabels(t.value, token).then((all) => all !== t.value && setTypes(all));
      }
    }
    if (s.status === 'fulfilled') setSuggestions(s.value);
    if (g.status === 'fulfilled') setFollowing(g.value);
    if (f.status === 'fulfilled') setFollowers(f.value);
    const failed = [c, t, s, g, f, rq, sq].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    setError(failed ? message(failed.reason) : null);
    setLoaded(true);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Runs one change, then reloads; a refusal is shown instead of thrown. */
  async function act(step: () => Promise<unknown>) {
    setError(null);
    try {
      await step();
      await load();
    } catch (err) {
      setError(message(err));
    }
  }

  /** Finds people by username (everyone when empty), 20 at a time. `more` continues after the last one shown. */
  const runSearch = useCallback(
    async (text: string, more = false, after?: string) => {
      setSearching(true);
      try {
        const rows = await searchUsers(text, token, { limit: SEARCH_PAGE, after: more ? after : undefined });
        setResults((cur) => (more ? [...cur, ...rows] : rows));
        setMoreResults(rows.length >= SEARCH_PAGE);
        setError(null);
      } catch (err) {
        setError(message(err));
      } finally {
        setSearching(false);
      }
    },
    [token]
  );

  // The Find tab searches while typing (after a short pause), and lists people when first opened.
  useEffect(() => {
    if (tab !== 'find') return;
    const timer = setTimeout(() => void runSearch(query), query ? 350 : 0);
    return () => clearTimeout(timer);
  }, [tab, query, runSearch]);

  const statuses = usePresence(
    [...contacts.map((c) => c.contactDid), ...threads.filter((t) => t.kind === 'dm').map((t) => t.peerDid),...following.map((f) => f.targetDid), ...followers.map((f) => f.followerDid)],
    token
  );
  /** Online people first, otherwise by name. */
  const sortedContacts = [...contacts]
    .filter((c) => !labelFilter || labelsOf(c).some((l) => l.toLowerCase() === labelFilter))
    .sort(
    (a, b) =>
      Number(isOnline(statuses.get(b.contactDid ?? ''))) - Number(isOnline(statuses.get(a.contactDid ?? ''))) ||
      contactLabel(a).localeCompare(contactLabel(b))
  );
  const onlineCount = contacts.filter((c) => isOnline(statuses.get(c.contactDid ?? ''))).length;
  const avatar = (name: string, who: string | null | undefined) => (
    <span className="presence-anchor">
      <span className="oli-member-avatar" style={{ background: avatarColor(name) }}>{name.slice(0, 2).toUpperCase()}</span>
      <OnlineDot presence={statuses.get(who ?? '')} />
    </span>
  );

  useNames(
    [...suggestions.map((x) => x.followerDid), ...following.map((x) => x.targetDid), ...followers.map((x) => x.followerDid), ...requests.map((x) => x.followerDid), ...sent.map((x) => x.targetDid), ...threads.map((t) => t.peerDid)],
    token
  );
  const contactDids = new Set(contacts.map((c) => c.contactDid));
  const followingDids = new Set(following.map((f) => f.targetDid));
  const requestedDids = new Set(sent.map((f) => f.targetDid));
  /** People I have a direct chat with who are not in my address book (the backend does not add them by itself). */
  const chatPeers = threads
    .filter((t) => t.kind === 'dm' && t.peerDid && t.peerDid !== did && !contactDids.has(t.peerDid))
    .map((t) => ({ did: t.peerDid as string, name: nameFor(t.peerDid) }));
  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'contacts', label: 'Contacts', count: contacts.length },
    { id: 'following', label: 'Following', count: following.length },
    { id: 'followers', label: 'Followers', count: followers.length },
    { id: 'requests', label: 'Requests', count: requests.length },
    { id: 'find', label: 'Find', count: 0 },
  ];

  return (
    <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {head ?? (
        <div className="oli-screen-head">
          <h1>People</h1>
          <p>Contacts, followers and finding someone</p>
        </div>
      )}

      <div className="oli-detail-tabs" style={{ padding: '8px 15px 0' }} role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`oli-detail-tab${tab === t.id ? ' active' : ''}`}
            onClick={() => setTab(t.id)}
            data-testid={`tab-${t.id}`}
          >
            {t.label}{t.count > 0 ? ` (${t.count})` : ''}
          </button>
        ))}
      </div>

      {error && <div className="auth-msg error" role="alert" style={{ margin: '4px 15px' }}>{error}</div>}
      {!loaded && <p className="oli-hint" style={{ padding: '0 15px' }}>Loading…</p>}

      <div className="oli-circle-scroll" style={{ padding: '8px 15px' }}>
        {tab === 'contacts' && (
          <>
            {suggestions.length > 0 && (
              <div data-testid="suggestions">
                <div className="oli-section-title">Follows you — add as a contact?</div>
                {suggestions.map((s) => (
                  <div key={s.followerDid} className="oli-member-row" data-testid="suggestion-row">
                    <span className="oli-member-info"><span className="oli-member-name">{nameFor(s.followerDid)}</span></span>
                    <button className="oli-btn oli-btn-sm oli-btn-primary" onClick={() => void act(() => addContactFromFollower(s.followerDid!, token))} data-testid="suggestion-add">Add</button>
                    <button className="oli-btn oli-btn-sm" onClick={() => void act(() => dismissSuggestion(s.followerDid!, token))} data-testid="suggestion-dismiss">Dismiss</button>
                  </div>
                ))}
              </div>
            )}

            {chatPeers.length > 0 && (
              <div data-testid="chat-peers">
                <div className="oli-section-title">You chat with — add as a contact?</div>
                {chatPeers.map((p) => (
                  <div key={p.did} className="oli-member-row" data-testid="chat-peer-row">
                    {avatar(p.name, p.did)}
                    <span className="oli-member-info">
                      <span className="oli-member-name">{p.name}</span>
                      <PresenceText presence={statuses.get(p.did)} />
                    </span>
                    <button className="oli-btn oli-btn-sm oli-btn-primary" onClick={() => void act(() => addContact(p.did, token))} data-testid="chat-peer-add">Add</button>
                    <button className="oli-btn oli-btn-sm" onClick={() => onMessage(shortDid(p.did))}>Message</button>
                  </div>
                ))}
              </div>
            )}

            {loaded && contacts.length === 0 && (
              <div className="oli-circle-empty">
                <h3>Your people will appear here</h3>
                <p>Contacts are people you add yourself — the app does not add them for you. Add someone you chat with above, accept a follower, or use Find to look someone up by username.</p>
              </div>
            )}
            {contacts.length > 0 && (
              <p className="oli-hint" data-testid="contacts-online">
                {onlineCount} of {contacts.length} online. {PRESENCE_RULE}
              </p>
            )}
            <form
              style={{ display: 'flex', gap: 8, margin: '4px 0 10px' }}
              onSubmit={(e) => {
                e.preventDefault();
                const nick = byNickname.trim().replace(/^@/, '').replace(/^did:przma:/, '');
                if (!nick) return;
                setByNickname('');
                void act(async () => {
                  try {
                    // Added while a label is shown: the new contact gets that label.
                    await addContactByNickname(nick, token, labelFilter ? [labelFilter] : []);
                  } catch (err) {
                    if (err instanceof BackendError && err.code === 'unknown_user') throw new Error(`No one is called “${nick}”. Check the nickname and try again.`);
                    throw err;
                  }
                });
              }}
              data-testid="add-by-nickname"
            >
              <input className="oli-input" style={{ flex: 1 }} value={byNickname} onChange={(e) => setByNickname(e.target.value)} placeholder="Add a contact by nickname" aria-label="Add a contact by nickname" data-testid="nickname-input" />
              <button className="oli-btn oli-btn-primary" type="submit" disabled={!byNickname.trim()} data-testid="nickname-add">Add</button>
            </form>

            {contacts.length > 0 && (
              <div className="commons-kinds" role="group" aria-label="Show contacts labelled" style={{ marginBottom: 8 }}>
                {[{ id: '', label: 'All' }, ...[...QUICK_LABELS, ...new Set(contacts.flatMap((x) => labelsOf(x).map((l) => l.toLowerCase())).filter((l) => !(QUICK_LABELS as readonly string[]).includes(l)))].map((l) => ({ id: l, label: labelName(l) }))].map((k) => (
                  <button key={k.id || 'all'} type="button" className={`commons-kind${labelFilter === k.id ? ' active' : ''}`} aria-pressed={labelFilter === k.id} onClick={() => setLabelFilter(k.id)} data-testid={`label-filter-${k.id || 'all'}`}>
                    {k.label}
                  </button>
                ))}
              </div>
            )}
            {labelFilter && sortedContacts.length === 0 && <p className="oli-hint" data-testid="label-none">No contacts labelled {labelName(labelFilter)} yet. Choose a label on a contact to add it.</p>}

            {sortedContacts.map((c) => (
              <div key={c.contactDid} className="oli-member-row" data-testid="contact-row" style={{ flexWrap: 'wrap' }}>
                {avatar(contactLabel(c), c.contactDid)}
                <span className="oli-member-info">
                  <span className="oli-member-name">{contactLabel(c)}</span>
                  {c.nickname && <span className="oli-hint">@{c.nickname}</span>}
                  {labelsOf(c).length > 0 && (
                    <span className="contact-labels" data-testid="contact-labels">
                      {labelsOf(c).map((l) => <span key={l} className="oli-role-pill">{labelName(l)}</span>)}
                    </span>
                  )}
                  <PresenceText presence={statuses.get(c.contactDid ?? '')} />
                </span>
                {types.length > 0 && (
                  <button
                    className="oli-btn oli-btn-sm"
                    onClick={() => setLabelling((cur) => (cur === c.contactDid ? null : (c.contactDid ?? null)))}
                    aria-expanded={labelling === c.contactDid}
                    data-testid="contact-labels-edit"
                  >
                    Labels
                  </button>
                )}
                <button className="oli-btn oli-btn-sm" onClick={() => onMessage(shortDid(c.contactDid))} data-testid="contact-message">Message</button>
                <button
                  className="oli-btn oli-btn-sm oli-btn-danger"
                  onClick={() => window.confirm(`Remove ${contactLabel(c)} from your contacts?`) && void act(() => removeContact(c.contactDid!, token))}
                  data-testid="contact-remove"
                >
                  Remove
                </button>
                {labelling === c.contactDid && (
                  <div style={{ flexBasis: '100%' }}>
                    <Choices
                      compact
                      hideLabel
                      multiple
                      label={`Labels of ${contactLabel(c)}`}
                      testId="contact-type"
                      options={types.map((t) => ({ value: t.name ?? '', label: labelName(t.name) }))}
                      value={labelsOf(c)}
                      onChange={(v) => void act(() => setContactLabels(c.contactDid!, v, token))}
                    />
                  </div>
                )}
              </div>
            ))}

            <form
              style={{ display: 'flex', gap: 8, marginTop: 14 }}
              onSubmit={(e) => {
                e.preventDefault();
                const name = newGroup;
                setNewGroup('');
                void act(() => createContactType(name, token));
              }}
            >
              <input className="oli-input" style={{ flex: 1 }} value={newGroup} onChange={(e) => setNewGroup(e.target.value)} placeholder="New label, e.g. Neighbours" aria-label="New contact label" data-testid="group-name" />
              <button className="oli-btn" type="submit" disabled={!newGroup.trim()} data-testid="group-create">Add label</button>
            </form>

            <button className="oli-btn oli-btn-sm" style={{ marginTop: 12 }} onClick={() => setTransferOpen((v) => !v)} aria-expanded={transferOpen} data-testid="contacts-transfer-toggle">
              {transferOpen ? 'Hide import and export' : 'Import or export contacts'}
            </button>
            {transferOpen && <ContactsTransfer contacts={contacts} label={labelFilter} labels={types.map((t) => t.name ?? '').filter(Boolean)} token={token} onImported={() => void load()} />}
          </>
        )}

        {tab === 'following' && (
          <>
            {loaded && following.length === 0 && <div className="oli-circle-empty"><h3>Not following anyone</h3><p>Find someone to follow their updates.</p></div>}
            {following.map((f) => (
              <div key={f.targetDid} className="oli-member-row" data-testid="following-row">
                {avatar(nameFor(f.targetDid), f.targetDid)}
                <span className="oli-member-info">
                  <span className="oli-member-name">{nameFor(f.targetDid)}</span>
                  <PresenceText presence={statuses.get(f.targetDid ?? '')} />
                </span>
                <button className="oli-btn oli-btn-sm" onClick={() => onMessage(shortDid(f.targetDid))}>Message</button>
                <button className="oli-btn oli-btn-sm oli-btn-danger" onClick={() => void act(() => unfollowUser(f.targetDid!, token))} data-testid="unfollow">Unfollow</button>
              </div>
            ))}
          </>
        )}

        {tab === 'followers' && (
          <>
            {loaded && followers.length === 0 && <div className="oli-circle-empty"><h3>No followers yet</h3></div>}
            {followers.map((f) => (
              <div key={f.followerDid} className="oli-member-row" data-testid="follower-row">
                {avatar(nameFor(f.followerDid), f.followerDid)}
                <span className="oli-member-info">
                  <span className="oli-member-name">{nameFor(f.followerDid)}</span>
                  <PresenceText presence={statuses.get(f.followerDid ?? '')} />
                </span>
                {!contactDids.has(f.followerDid) && (
                  <button className="oli-btn oli-btn-sm" onClick={() => void act(() => addContactFromFollower(f.followerDid!, token))} data-testid="follower-add">Add as contact</button>
                )}
                {followingDids.has(f.followerDid) ? null : requestedDids.has(f.followerDid) ? (
                  <button className="oli-btn oli-btn-sm" onClick={() => void act(() => cancelFollowRequest(f.followerDid!, token))} title="Cancel the request" data-testid="follower-requested">Requested</button>
                ) : (
                  <button className="oli-btn oli-btn-sm oli-btn-primary" onClick={() => void act(() => followUser(f.followerDid!, token))} data-testid="follower-follow-back">Follow back</button>
                )}
                <button
                  className="oli-btn oli-btn-sm oli-btn-danger"
                  onClick={() => window.confirm(`Remove ${nameFor(f.followerDid)} as a follower? They stop seeing what you share with followers.`) && void act(() => removeFollower(f.followerDid!, token))}
                  data-testid="follower-remove"
                >
                  Remove
                </button>
              </div>
            ))}
          </>
        )}

        {tab === 'requests' && (
          <>
            <div className="oli-section-title">Asked to follow you</div>
            {loaded && requests.length === 0 && <p className="oli-hint" data-testid="no-requests">No one is waiting for your answer.</p>}
            {requests.map((r) => (
              <div key={r.followerDid} className="oli-member-row" data-testid="request-row">
                {avatar(nameFor(r.followerDid), r.followerDid)}
                <span className="oli-member-info">
                  <span className="oli-member-name">{nameFor(r.followerDid)}</span>
                  <span className="oli-hint">wants to follow you</span>
                </span>
                <button className="oli-btn oli-btn-sm oli-btn-primary" onClick={() => void act(() => approveFollowRequest(r.followerDid!, token))} data-testid="request-approve">Approve</button>
                <button className="oli-btn oli-btn-sm" onClick={() => void act(() => denyFollowRequest(r.followerDid!, token))} data-testid="request-deny">Deny</button>
              </div>
            ))}

            <div className="oli-section-title" style={{ marginTop: 16 }}>Waiting for their answer</div>
            {loaded && sent.length === 0 && <p className="oli-hint" data-testid="no-sent">You have no open requests.</p>}
            {sent.map((r) => (
              <div key={r.targetDid} className="oli-member-row" data-testid="sent-row">
                {avatar(nameFor(r.targetDid), r.targetDid)}
                <span className="oli-member-info">
                  <span className="oli-member-name">{nameFor(r.targetDid)}</span>
                  <span className="oli-hint">Requested</span>
                </span>
                <button className="oli-btn oli-btn-sm" onClick={() => void act(() => cancelFollowRequest(r.targetDid!, token))} data-testid="sent-cancel">Cancel request</button>
              </div>
            ))}
          </>
        )}

        {tab === 'find' && (
          <>
            <input className="oli-input" style={{ width: '100%' }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people by username" aria-label="Search people" data-testid="find-input" />
            <p className="oli-hint">Only active PRZMA users are listed. Following someone sends a request they have to approve.</p>

            {!searching && results.length === 0 && <p className="oli-hint" data-testid="find-none">{query.trim() ? 'No one matches that.' : 'No other people yet.'}</p>}
            {results.map((u) => {
              const state = followingDids.has(u.did) ? 'following' : requestedDids.has(u.did) ? 'requested' : u.followState;
              return (
                <div key={u.did} className="oli-member-row" data-testid="find-result">
                  {avatar(u.displayName, u.did)}
                  <span className="oli-member-info">
                    <span className="oli-member-name">{u.displayName}</span>
                    {u.followsMe && <span className="oli-hint">Follows you</span>}
                  </span>
                  {u.isMe || u.did === did ? (
                    <span className="oli-hint">That is you</span>
                  ) : (
                    <>
                      {state === 'following' ? (
                        <button className="oli-btn oli-btn-sm" onClick={() => void act(() => unfollowUser(u.did, token))} data-testid="find-unfollow">Following ✓</button>
                      ) : state === 'requested' ? (
                        <button className="oli-btn oli-btn-sm" onClick={() => void act(() => cancelFollowRequest(u.did, token))} title="Cancel the request" data-testid="find-requested">Requested</button>
                      ) : (
                        <button className="oli-btn oli-btn-sm" onClick={() => void act(() => followUser(u.did, token))} data-testid="find-follow">Follow</button>
                      )}
                      {!contactDids.has(u.did) && (
                        <button className="oli-btn oli-btn-sm oli-btn-primary" onClick={() => void act(() => addContact(u.did, token))} data-testid="find-add">Add contact</button>
                      )}
                      <button className="oli-btn oli-btn-sm" onClick={() => onMessage(shortDid(u.did))} data-testid="find-message">Message</button>
                    </>
                  )}
                </div>
              );
            })}
            {searching && <p className="oli-hint">Searching…</p>}
            {moreResults && !searching && (
              <button className="oli-btn" style={{ marginTop: 8 }} onClick={() => void runSearch(query, true, results[results.length - 1]?.nickname)} data-testid="find-more">Show more</button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
