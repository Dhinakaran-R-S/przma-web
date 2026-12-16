'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  arrange,
  explainAccess,
  fetchPublished,
  getCommonsSummary,
  kindOf,
  knownPeople,
  listCommonsFeed,
  listPublished,
  loadCommunity,
  mergeOwned,
  publishFile,
  type CommonsFile,
  type CommonsSummary,
  type Kind,
  type OwnedFile,
  type Person,
  type PersonFiles,
  type SortBy,
} from '@/lib/backend/commons';
import { normalizeDid } from '@/lib/backend/chat';
import { lookupUser, shortDid } from '@/lib/backend/people';
import { saveBlobAs } from '@/lib/backend/attachments';
import FileTile from '@/components/files/FileTile';
import { MAX_UPLOAD_BYTES } from '@/lib/backend/vault-sync';
import { noteAction } from '@/lib/note-action';
import '@/components/chat/presence.css'; // the tab styles
import './commons.css';
import Choices from '@/components/app-shell/Choices';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function sizeLabel(bytes: number | null | undefined): string {
  const n = bytes ?? 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const day = (iso: string | number | null | undefined) => {
  if (iso == null) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
};

type View = 'all' | 'mine';

/** People added by name, remembered in this browser only (a convenience, never needed). */
const storeKey = (did: string) => `przma.commons.people:${did}`;
function readAdded(did: string): Person[] {
  try {
    const list = JSON.parse(window.localStorage.getItem(storeKey(did)) ?? '[]') as Person[];
    return Array.isArray(list) ? list.filter((p) => p && typeof p.did === 'string' && typeof p.name === 'string') : [];
  } catch {
    return [];
  }
}
function saveAdded(did: string, people: Person[]) {
  try {
    window.localStorage.setItem(storeKey(did), JSON.stringify(people));
  } catch {
    /* storage blocked: the list just is not remembered */
  }
}

/**
 * Commons: public files.
 *  - All Commons: everyone's public files in one list, searchable by file or by person.
 *  - My Commons: the person's own, and where they publish.
 */
export default function CommonsContainer({ did, token }: { did: string; token: string }) {
  const [view, setView] = useState<View>('all');
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind | 'All'>('All');
  const [sort, setSort] = useState<SortBy>('newest');

  // ── mine ───────────────────────────────────────────────────────────────
  const [files, setFiles] = useState<CommonsFile[]>([]);
  const [summary, setSummary] = useState<CommonsSummary | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [chosen, setChosen] = useState<File | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // ── everyone ───────────────────────────────────────────────────────────
  const [people, setPeople] = useState<Person[]>([]);
  const [results, setResults] = useState<Map<string, PersonFiles>>(new Map());
  const [loadingAll, setLoadingAll] = useState(false);
  const [owner, setOwner] = useState('');
  const [find, setFind] = useState('');
  const [finding, setFinding] = useState(false);
  const started = useRef(false);
  // The backend's feed of everyone's public files (newest first, in pages). Where an older backend has no feed,
  // the screen asks person by person instead ('people').
  const [feed, setFeed] = useState<OwnedFile[]>([]);
  const [feedNext, setFeedNext] = useState<number | null>(null);
  const [feedMode, setFeedMode] = useState<'loading' | 'feed' | 'people'>('loading');
  const [moreBusy, setMoreBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setFiles(await listPublished(token));
      setStatus('ready');
      setError(null);
    } catch (err) {
      setError(message(err));
      setStatus('error');
    }
    setSummary(await getCommonsSummary(token)); // a missing summary just hides the cards
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadEveryone = useCallback(
    async (list: Person[]) => {
      setLoadingAll(true);
      await loadCommunity(token, list, (done) => setResults((cur) => new Map(cur).set(done.person.did, done)));
      setLoadingAll(false);
    },
    [token]
  );

  // First time the "All" tab is shown: the backend's feed of everyone's public files.
  useEffect(() => {
    if (view !== 'all' || started.current) return;
    started.current = true;
    void (async () => {
      setLoadingAll(true);
      const added = readAdded(did).filter((p) => p.did !== did);
      try {
        const page = await listCommonsFeed(token);
        setFeed(page.files);
        setFeedNext(page.next);
        setFeedMode('feed');
        setPeople(added);
        setLoadingAll(false);
        if (added.length > 0) await loadEveryone(added); // people looked up by name before
        return;
      } catch (err) {
        console.warn('Commons feed not available, asking person by person:', err);
        setFeedMode('people');
      }
      const merged = new Map<string, Person>();
      for (const p of [...(await knownPeople(token)), ...added]) if (p.did !== did && !merged.has(p.did)) merged.set(p.did, p);
      const list = [...merged.values()];
      setPeople(list);
      await loadEveryone(list);
    })();
  }, [view, token, did, loadEveryone]);

  async function loadMoreFeed() {
    if (feedNext == null) return;
    setMoreBusy(true);
    try {
      const page = await listCommonsFeed(token, feedNext);
      setFeed((cur) => mergeOwned(cur, page.files));
      setFeedNext(page.next);
    } catch (err) {
      setError(explainAccess(err));
    } finally {
      setMoreBusy(false);
    }
  }

  const tooBig = !!chosen && chosen.size > MAX_UPLOAD_BYTES;

  function choose(file: File | null) {
    setChosen(file);
    setAgreed(false);
    setError(null);
    setNotice(null);
  }

  function reset() {
    choose(null);
    if (inputRef.current) inputRef.current.value = '';
  }

  async function publish() {
    if (!chosen || !agreed || tooBig) return;
    setBusy(true);
    setError(null);
    try {
      const { indexWarning, alreadyThere } = await publishFile(chosen, token);
      noteAction(did, 'Upload', `Published "${chosen.name}" to Commons`, 'FileRecord');
      const name = chosen.name;
      reset();
      setNotice(alreadyThere ? `“${name}” is already in Commons.` : indexWarning ?? `“${name}” is published.`);
      await load();
      if (feedMode === 'feed') void listCommonsFeed(token).then((p) => setFeed((cur) => mergeOwned(p.files, cur))).catch(() => undefined);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  function show(next: View) {
    setView(next);
    setError(null);
    setDetail(null);
    setNotice(null);
    setQuery('');
    setKind('All');
    setOwner('');
  }

  /** Looks a person up by username and adds them to the list. */
  async function addPerson(e: React.FormEvent) {
    e.preventDefault();
    const target = normalizeDid(find);
    if (!target) {
      setError('Enter a username (letters, numbers, . _ - only).');
      return;
    }
    if (target === did) {
      setError('That is you: your shared files are under My shared files.');
      return;
    }
    setFinding(true);
    setError(null);
    setNotice(null);
    try {
      const account = await lookupUser(shortDid(target), token);
      if (!account?.did) {
        setError('No one has that username.');
        return;
      }
      const person: Person = { did: account.did, name: account.displayName || account.nickname || shortDid(account.did) };
      if (!people.some((p) => p.did === person.did)) {
        const next = [...people, person];
        setPeople(next);
        saveAdded(did, [...readAdded(did), person]);
      }
      setFind('');
      setOwner(person.did);
      await loadEveryone([person]);
      setNotice(`${person.name} added.`);
    } catch (err) {
      setError(message(err));
    } finally {
      setFinding(false);
    }
  }

  async function download(file: OwnedFile) {
    setError(null);
    setDetail(null);
    try {
      saveBlobAs(await fetchPublished(file, token, file.ownerDid && file.ownerDid !== did ? file.ownerDid : undefined), file.name);
    } catch (err) {
      const theirs = !!file.ownerDid && file.ownerDid !== did;
      setError(theirs ? explainAccess(err) : message(err));
      setDetail(theirs ? message(err) : null);
    }
  }

  // Everyone's files: the feed, plus mine and anyone looked up by name (each file once).
  const everyone: OwnedFile[] = useMemo(() => {
    const fromFeed = feed.map((f) => (f.ownerDid === did ? { ...f, ownerName: 'You' } : f));
    const mine = feedMode === 'feed' ? [] : files.map((f) => ({ ...f, ownerDid: did, ownerName: 'You' }));
    const theirs = [...results.values()].flatMap((r) => r.files);
    return mergeOwned(fromFeed, mine, theirs);
  }, [feed, feedMode, files, results, did]);

  const here: OwnedFile[] = view === 'mine' ? files : everyone;
  const kinds = useMemo(() => [...new Set(here.map(kindOf))].sort(), [here]);
  const shown = useMemo(
    () => arrange(here, { query, kind, sort, owner: view === 'all' && owner ? owner : undefined }),
    [here, query, kind, sort, owner, view]
  );
  const publicTotal = summary?.publicCount ?? files.length;
  const refused = [...results.values()].filter((r) => r.state === 'refused');
  const failed = [...results.values()].filter((r) => r.state === 'error');
  const byOwner = new Map<string, string>();
  for (const f of everyone) if (f.ownerDid) byOwner.set(f.ownerDid, f.ownerDid === did ? 'You' : (f.ownerName ?? shortDid(f.ownerDid)));
  const owners = [
    { did: '', name: 'Everyone' },
    ...[...byOwner].map(([id, name]) => ({ did: id, name })).sort((x, y) => (x.did === did ? -1 : y.did === did ? 1 : x.name.localeCompare(y.name))),
  ];
  const peopleCount = byOwner.size;

  return (
    <div className="oli-content-inner" data-testid="commons-status" data-status={status}>
      <div className="oli-screen-head">
        <h1>Commons</h1>
        <p>{view === 'all' ? 'Files that everyone on PRZMA can see and download.' : 'The files you have shared with everyone.'}</p>
      </div>

      <div className="hub-tabs" role="tablist" aria-label="Commons">
        <button type="button" role="tab" aria-selected={view === 'all'} className={`hub-tab${view === 'all' ? ' active' : ''}`} onClick={() => show('all')} data-testid="commons-tab-all">
          Everyone&apos;s files
        </button>
        <button type="button" role="tab" aria-selected={view === 'mine'} className={`hub-tab${view === 'mine' ? ' active' : ''}`} onClick={() => show('mine')} data-testid="commons-tab-mine">
          My shared files
        </button>
      </div>

      <div className="commons-body">
        {view === 'mine' && (
          <>
            <section className="commons-cards" aria-label="Summary" data-testid="commons-summary">
              <div className="commons-card">
                <span className="commons-card-value" data-testid="commons-count">{publicTotal}</span>
                <span className="commons-card-label">Published files</span>
              </div>
              {summary && (
                <>
                  <div className="commons-card">
                    <span className="commons-card-value">{summary.privateCount}</span>
                    <span className="commons-card-label">Private files</span>
                  </div>
                  {summary.businessCount > 0 && (
                    <div className="commons-card">
                      <span className="commons-card-value">{summary.businessCount}</span>
                      <span className="commons-card-label">Business files</span>
                    </div>
                  )}
                  <div className="commons-card">
                    <span className="commons-card-value commons-card-date">{day(summary.lastUpload)}</span>
                    <span className="commons-card-label">Last upload</span>
                  </div>
                </>
              )}
            </section>

            {summary && summary.types.length > 0 && (
              <p className="commons-types" data-testid="commons-types">
                {summary.types.map(([type, n]) => (
                  <span key={type} className="oli-role-pill">{type} · {n}</span>
                ))}
              </p>
            )}

            <p className="oli-hint">
              Files you share here appear in Everyone's files, where every signed-in user can see and download them.
            </p>
          </>
        )}

        {error && (
          <div className="auth-msg error" role="alert" data-testid="commons-error">
            {error}
            {detail && detail !== error && (
              <details className="commons-detail">
                <summary>Details for support</summary>
                <code data-testid="commons-detail">{detail}</code>
              </details>
            )}
          </div>
        )}
        {notice && <div className="auth-msg" role="status" data-testid="commons-notice">{notice}</div>}

        {view === 'mine' && (
          <section aria-label="Publish a file">
            <label
              className={`commons-drop${over ? ' over' : ''}`}
              htmlFor="commons-file"
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) choose(dropped);
              }}
            >
              <strong>{chosen ? chosen.name : 'Choose a file to publish'}</strong>
              <span className="oli-hint">{chosen ? sizeLabel(chosen.size) : `or drop it here · up to ${sizeLabel(MAX_UPLOAD_BYTES)}`}</span>
            </label>
            <input
              id="commons-file"
              ref={inputRef}
              type="file"
              className="commons-file-input"
              data-testid="commons-input"
              onChange={(e) => choose(e.target.files?.[0] ?? null)}
            />
            {tooBig && <p className="auth-msg error" role="alert">That file is too large: the limit is {sizeLabel(MAX_UPLOAD_BYTES)}.</p>}
            {chosen && !tooBig && (
              <>
                <label className="oli-check-row">
                  <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} data-testid="commons-agree" />{' '}
                  I understand “{chosen.name}” will be visible to <strong>every signed-in user</strong>, who can download it, and
                  counted in the platform’s public index, and that it <strong>cannot be unpublished or deleted</strong> from here. It is
                  not encrypted.
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="ghost-btn" onClick={() => void publish()} disabled={!agreed || busy} data-testid="commons-publish">
                    {busy ? 'Publishing…' : 'Publish'}
                  </button>
                  <button className="ghost-btn" onClick={reset} disabled={busy}>Cancel</button>
                </div>
              </>
            )}
          </section>
        )}

        {view === 'all' && (
          <section aria-label="Find a person">
            <form className="commons-tools" onSubmit={(e) => void addPerson(e)}>
              <input
                className="oli-input"
                placeholder="Look up someone's shared files by username"
                aria-label="Look up someone's shared files by username"
                value={find}
                onChange={(e) => setFind(e.target.value)}
                data-testid="commons-who"
              />
              <button className="ghost-btn" type="submit" disabled={!find.trim() || finding} data-testid="commons-open">
                {finding ? 'Looking…' : 'Add'}
              </button>
            </form>
            <p className="oli-hint" data-testid="commons-sources">
              {loadingAll
                ? 'Loading the public files…'
                : `${shown.length === everyone.length ? everyone.length : `${shown.length} of ${everyone.length}`} files from ${peopleCount} ${peopleCount === 1 ? 'person' : 'people'}, newest first.${
                    feedMode === 'feed'
                      ? `${feedNext != null ? ' Search looks through what is shown; load older files below to include them.' : ''}`
                      : ' This backend has no Commons feed, so the list covers you, your contacts and the people you follow or who follow you, plus anyone you add.'
                  }`}
            </p>
          </section>
        )}

        <h2 className="oli-section-title" style={{ margin: '14px 0 4px' }}>{view === 'mine' ? 'Published' : 'Public files'}</h2>

        {here.length > 0 && (
          <div className="commons-tools">
            <input
              className="oli-input"
              type="search"
              placeholder={view === 'all' ? 'Search by file or person' : 'Search by name'}
              aria-label="Search published files"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="commons-search"
            />
            {view === 'all' && owners.length > 1 && owners.length <= 4 && (
              <Choices compact hideLabel label="Person" testId="commons-owner" options={owners.map((p) => ({ value: p.did, label: p.name }))} value={owner} onChange={setOwner} />
            )}
            <Choices
              compact
              hideLabel
              label="Sort by"
              testId="commons-sort"
              options={[
                { value: 'newest', label: 'Newest first' },
                { value: 'oldest', label: 'Oldest first' },
                { value: 'name', label: 'Name' },
                { value: 'size', label: 'Largest first' },
              ]}
              value={sort}
              onChange={(v) => setSort(v as SortBy)}
            />
          </div>
        )}
        {view === 'all' && owner && (
          <p className="oli-hint" data-testid="commons-owner-chip">
            Showing only <strong>{byOwner.get(owner) ?? 'this person'}</strong>&apos;s files.{' '}
            <button type="button" className="commons-person" onClick={() => setOwner('')} data-testid="commons-owner-clear">Show everyone</button>
          </p>
        )}
        {kinds.length > 1 && (
          <div className="commons-kinds" role="group" aria-label="Type">
            {(['All', ...kinds] as (Kind | 'All')[]).map((k) => (
              <button
                key={k}
                type="button"
                className={`commons-kind${kind === k ? ' active' : ''}`}
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
                data-testid={`commons-kind-${k}`}
              >
                {k}
              </button>
            ))}
          </div>
        )}

        {view === 'mine' && status === 'loading' && <p className="oli-hint">Loading…</p>}
        {view === 'mine' && status === 'ready' && files.length === 0 && (
          <p className="oli-hint" data-testid="commons-empty">Nothing published yet.</p>
        )}
        {view === 'all' && !loadingAll && here.length === 0 && (
          <p className="oli-hint" data-testid="commons-empty">Nothing has been shared yet. Share a file from your Vault and it will appear here.</p>
        )}
        {here.length > 0 && shown.length === 0 && <p className="oli-hint" data-testid="commons-none">No file matches.</p>}
        {shown.map((f) => (
          <div key={`${f.ownerDid ?? 'me'}:${f.id ?? `${f.name}-${f.contentCas}`}`} className="oli-member-row" data-testid="commons-row">
            <span className="file-tile-box" aria-hidden="true"><FileTile name={f.name ?? ''} mime={f.mimeType} size={f.sizeBytes} cacheKey={`c:${f.ownerDid ?? 'me'}:${f.contentCas ?? f.id}`} load={f.contentCas ? () => fetchPublished(f, token, f.ownerDid && f.ownerDid !== did ? f.ownerDid : undefined) : undefined} /></span>
            <span className="oli-member-info">
              <span className="oli-member-name">{f.name || 'file'}</span>
              <span className="oli-hint">
                {view === 'all' && (
                  <button
                    type="button"
                    className="commons-person"
                    title={`Show only ${f.ownerName ?? 'your'} files`}
                    onClick={() => f.ownerDid && setOwner(f.ownerDid)}
                    data-testid="commons-owner-name"
                  >
                    {f.ownerName ?? 'You'}
                  </button>
                )}{view === 'all' ? ' · ' : ''}
                {kindOf(f)} · {sizeLabel(f.sizeBytes)}
                {f.createdAt ? ` · ${day(f.createdAt / 1000)}` : ''}
              </span>
            </span>
            <button className="ghost-btn" onClick={() => void download(f)} data-testid="commons-download">Download</button>
          </div>
        ))}

        {view === 'all' && feedMode === 'feed' && feedNext != null && (
          <button className="ghost-btn" onClick={() => void loadMoreFeed()} disabled={moreBusy} data-testid="commons-more">
            {moreBusy ? 'Loading…' : 'Load older files'}
          </button>
        )}

        {view === 'all' && feedMode === 'people' && refused.length > 0 && (
          <details className="commons-detail" data-testid="commons-refused">
            <summary>
              {refused.length} {refused.length === 1 ? 'person’s' : 'people’s'} public files cannot be opened yet
            </summary>
            <p className="oli-hint">{refused[0].reason}</p>
            <p className="oli-hint">{refused.map((r) => r.person.name).join(', ')}</p>
          </details>
        )}
        {view === 'all' && feedMode === 'people' && failed.length > 0 && (
          <p className="oli-hint" data-testid="commons-failed">
            {failed.length} {failed.length === 1 ? 'person’s' : 'people’s'} files could not be loaded: {failed.map((r) => r.person.name).join(', ')}.
          </p>
        )}
      </div>
    </div>
  );
}
