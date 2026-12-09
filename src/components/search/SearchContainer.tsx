'use client';

import { useCallback, useEffect, useState } from 'react';
import Icon from '@/components/app-shell/Icon';
import {
  SEARCH_MODES,
  indexText,
  scoreLabel,
  searchPieces,
  searchStats,
  snippet,
  type SearchHit,
  type SearchMode,
  type SearchStats,
} from '@/lib/backend/search';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const MODE_LABEL: Record<SearchMode, string> = {
  hybrid: 'Meaning and words',
  vector: 'Meaning only',
  keyword: 'Words only',
};

export default function SearchContainer({ token }: { token: string }) {
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<SearchMode>('hybrid');
  const [hits, setHits] = useState<SearchHit[] | null>(null); // null = nothing searched yet
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<SearchStats | null>(null);

  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    try {
      setStats(await searchStats(token));
    } catch {
      setStats(null); // the count is a nicety; searching still works without it
    }
  }, [token]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    setError(null);
    try {
      setHits((await searchPieces(q, token, { mode })).results ?? []);
    } catch (err) {
      setError(message(err));
    } finally {
      setSearching(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(null);
    try {
      const res = await indexText({ text, title }, token);
      setSaved(`Saved for search (${res.chunks} ${res.chunks === 1 ? 'piece' : 'pieces'}).`);
      setText('');
      setTitle('');
      await loadStats();
    } catch (err) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }

  const empty = stats?.exists === false || (stats?.exists && (stats.rows ?? 0) === 0);

  return (
    <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div className="oli-screen-head">
        <h1>Search</h1>
        <p>
          {stats?.exists && (stats.rows ?? 0) > 0
            ? `${stats.rows} ${stats.rows === 1 ? 'piece' : 'pieces'} saved for search`
            : 'Find things you saved, by meaning or by words'}
        </p>
      </div>

      <form onSubmit={search} style={{ display: 'flex', gap: 8, padding: '12px 15px 4px', flexWrap: 'wrap' }}>
        <input
          className="oli-input"
          style={{ flex: 1, minWidth: 180 }}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ask in your own words…"
          aria-label="Search"
          data-testid="search-input"
        />
        <select className="oli-input" style={{ width: 'auto' }} value={mode} onChange={(e) => setMode(e.target.value as SearchMode)} aria-label="Search by" data-testid="search-mode">
          {SEARCH_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
        <button className="oli-btn oli-btn-primary" type="submit" disabled={searching || !q.trim()} data-testid="search-go">
          <Icon name="eye" size={14} /> {searching ? 'Searching…' : 'Search'}
        </button>
      </form>

      {error && <div className="auth-msg error" role="alert" style={{ margin: '4px 15px' }}>{error}</div>}

      <div className="oli-circle-scroll" style={{ padding: '8px 15px' }} data-testid="results">
        {hits === null && empty && (
          <div className="oli-circle-empty">
            <h3>Nothing saved for search yet</h3>
            <p>Use “Add to search” below to save some text, then ask a question about it.</p>
          </div>
        )}
        {hits !== null && hits.length === 0 && (
          <div className="oli-circle-empty" data-testid="no-results">
            <h3>No matches</h3>
            <p>Try other words, or switch to “Meaning only”.</p>
          </div>
        )}
        {hits?.map((h) => (
          <div key={h.id} className="oli-member-row" style={{ alignItems: 'flex-start' }} data-testid="result">
            <span className="oli-member-info">
              <span className="oli-member-name">{h.title || h.source_id}</span>
              <span style={{ display: 'block', fontSize: 13 }}>{snippet(h.text)}</span>
              <span className="oli-hint">{h.source_type} · {scoreLabel(h.score)}</span>
            </span>
          </div>
        ))}
      </div>

      <div style={{ padding: '4px 15px 16px' }}>
        <button className="oli-btn oli-btn-sm" onClick={() => setAdding((v) => !v)} aria-expanded={adding} data-testid="toggle-add">
          <Icon name="plus" size={14} /> {adding ? 'Close' : 'Add to search'}
        </button>
        {saved && <div className="auth-msg" role="status" style={{ marginTop: 8 }} data-testid="saved">{saved}</div>}
        {adding && (
          <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }} data-testid="add-form">
            <p className="oli-hint">
              Text you add here is sent to the server and indexed so it can be searched. Nothing is added automatically.
            </p>
            <input className="oli-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" aria-label="Title" data-testid="add-title" />
            <textarea className="oli-input" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste or type the text to save" aria-label="Text to save" data-testid="add-text" />
            <button className="oli-btn oli-btn-primary" type="submit" disabled={saving || !text.trim()} data-testid="add-save">
              {saving ? 'Saving…' : 'Save for search'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
